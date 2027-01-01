"""Trajectory visualization widget for Jupyter notebooks."""

from __future__ import annotations

import warnings
from collections.abc import Mapping
from typing import Any

import numpy as np
import traitlets as tl

from matterviz.formula import ELEMENTS
from matterviz.interop import has_class, is_structure_like
from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._binary import (
    ase_site_arrays,
    calculator_results,
    frame_input,
    is_binary_envelope,
    site_arrays,
    site_vectors,
    stacked_envelope,
    trajectory_to_envelope,
)
from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._traits import JsonInt, normalized_trait, optional_trait


def _is_number(value: Any) -> bool:
    """Recognize real numeric scalars, including 0-d arrays and excluding booleans."""
    if isinstance(value, int):
        return not isinstance(value, bool)
    return (
        isinstance(value, (float, np.number, np.ndarray))
        and np.ndim(value) == 0
        and np.asarray(value).dtype.kind in "iuf"
    )


def _frame_inputs(
    items: Any, *, binary: bool
) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """Structure dict and properties of every frame (see ``frame_input``), with one
    warning for all frames whose ASE calculator holds results of other atoms.
    """
    frames = [frame_input(item, binary=binary) for item in items]
    _warn_stale([stale for *_, stale in frames])
    return [(structure, properties) for structure, properties, _ in frames]


def _warn_stale(stale: list[bool]) -> None:
    """Warn if the calculators of any frames hold results of other atoms."""
    if any(stale):
        warnings.warn(
            f"Left out the calculator results (energy, forces, ...) of {sum(stale)} of "
            f"{len(stale)} trajectory frames: their ASE calculator holds results of "
            "other atoms, as it was shared between frames or the atoms changed after "
            "the calculation. Give each frame a SinglePointCalculator with its own "
            "results.",
            stacklevel=3,
        )


def _ase_envelope(items: Any, metadata: dict[str, Any]) -> dict[str, Any] | None:
    """Binary envelope of frames that are all plain ASE Atoms (``ase_site_arrays``),
    None for others and for what ``trajectory_to_envelope`` rejects.
    """
    frames, stale = [], []
    for item in items:
        atoms, props = item, {}
        if isinstance(item, Mapping):
            props = {key: val for key, val in item.items() if key != "structure"}
            atoms = item.get("structure")
        if (arrays := ase_site_arrays(atoms)) is None:
            return None
        results, is_stale = calculator_results(atoms)
        frames.append((arrays, {**atoms.info, **results, **props}))
        stale.append(is_stale)
    if envelope := trajectory_to_envelope(frames, metadata):
        _warn_stale(stale)
    return envelope


def _run_metadata(items: Any, metadata: Any) -> dict[str, Any]:
    """A run's own metadata with the unit interop converts ASE velocities to."""
    own = metadata if isinstance(metadata, dict) else {}
    for item in items:
        atoms = item.get("structure") if isinstance(item, Mapping) else item
        if has_class(atoms, "ase.atoms.Atoms") and atoms.has("momenta"):
            return {"velocity_unit": "A/fs"} | own
    return own


def _complete_frames(trajectory_data: dict[str, Any]) -> dict[str, Any]:
    """``{"frames": [{"structure", "step"?, "metadata"?}]}`` with structure objects
    as dicts. ``metadata`` gains the frame's other keys and its structure's properties
    and calculator results, as MatterViz reads no others. It reads the rest (bare
    species symbols, default site labels, ``step`` defaulting to the frame index,
    per-atom ``force``/``forces`` metadata as site vectors with
    ``force_max``/``force_norm``) and reports schema errors itself.

    Raises:
        TypeError: If there is no ``frames`` list.
        ValueError: If there are no frames or one is not a dict with a ``structure``.
    """
    if not isinstance(input_frames := trajectory_data.get("frames"), list | tuple):
        raise TypeError(
            f"trajectory dicts need a 'frames' list, got keys={list(trajectory_data)}"
        )
    if not input_frames:
        raise ValueError("trajectories need at least one frame")
    items, own_fields = [], []
    for frame_idx, frame in enumerate(input_frames):
        if is_structure_like(frame):  # bare structures among frame dicts
            frame = {"structure": frame}  # ruff: ignore[redefined-for-or-with-target]
        if not isinstance(frame, dict) or "structure" not in frame:
            keys = list(frame) if isinstance(frame, dict) else type(frame).__name__
            raise ValueError(
                f"trajectory frame {frame_idx} must be a structure or a dict with "
                f"a 'structure' key, got {keys}"
            )
        own = {key: frame[key] for key in ("step", "metadata") if key in frame}
        items.append({key: val for key, val in frame.items() if key not in own})
        own_fields.append(own)
    frames = []
    inputs = _frame_inputs(items, binary=False)
    for (structure, props), own in zip(inputs, own_fields, strict=True):
        if props:
            own["metadata"] = props | (own.get("metadata") or {})
        frames.append({"structure": structure, **own})
    run = {**trajectory_data, "frames": frames}
    if metadata := _run_metadata(items, trajectory_data.get("metadata")):
        run["metadata"] = metadata
    return run


def _frames_trajectory(
    items: list[Any] | tuple[Any, ...], metadata: Any = None
) -> dict[str, Any]:
    """Convert a sequence of structures or ``{"structure", **props}`` dicts to a
    binary envelope, else a matterviz trajectory dict with one frame per item.
    """
    if not items:  # MatterViz needs a frame to show
        raise ValueError("trajectories need at least one frame")
    metadata = _run_metadata(items, metadata)
    if envelope := _ase_envelope(items, metadata):
        return envelope
    frames = _frame_inputs(items, binary=True)
    arrays = [(site_arrays(structure), props) for structure, props in frames]
    if envelope := trajectory_to_envelope(arrays, metadata):
        return envelope
    json_frames: list[dict[str, Any]] = []
    for step_idx, (structure, properties) in enumerate(frames):
        frame = {"structure": structure, "step": properties.get("step", step_idx)}
        if properties:
            frame["metadata"] = properties
        json_frames.append(frame)
    return {"frames": json_frames, "metadata": metadata}


def _pymatgen_envelope(trajectory: Any) -> dict[str, Any] | None:
    """Binary envelope of a pymatgen Trajectory, read from its arrays: not frame by
    frame (``trajectory[idx]`` converts displacement coords to positions in place
    and wraps sites into the cell), so coordinates stay unwrapped and the input
    unchanged. None for what needs JSON: species other than plain elements, site
    properties other than 3-vectors, a molecule's net charge or non-default spin.

    Raises:
        ValueError: For displacement coords without base positions.
    """
    symbols = [str(specie) for specie in trajectory.species]
    if not set(symbols) <= set(ELEMENTS):
        return None
    numbers = [ELEMENTS.index(symbol) + 1 for symbol in symbols]
    coords = np.asarray(trajectory.coords, dtype=float)
    if trajectory.coords_are_displacement:  # as pymatgen's to_positions
        if trajectory.base_positions is None:
            raise ValueError(
                "pymatgen Trajectory with coords_are_displacement=True needs "
                "base_positions"
            )
        coords = np.asarray(trajectory.base_positions, dtype=float) + coords.cumsum(0)
    n_frames = len(coords)
    site_props = trajectory.site_properties
    if site_props is None or isinstance(site_props, Mapping):  # shared by all frames
        site_props = [site_props] * n_frames
    frame_props = trajectory.frame_properties or [None] * n_frames
    frame_data = [
        (vectors, props or {})
        for site_columns, props in zip(site_props, frame_props, strict=True)
        if (vectors := site_vectors(site_columns or {}, len(numbers))) is not None
    ]
    if len(frame_data) < n_frames:  # site properties other than 3-vectors
        return None
    if trajectory.lattice is None:  # a molecule, in Cartesian coords
        spin = trajectory.spin_multiplicity
        if trajectory.charge or spin not in (None, 1 + sum(numbers) % 2):
            return None
        return stacked_envelope(numbers, (False,) * 3, coords, None, frame_data)
    cells = np.asarray(trajectory.lattice, dtype=float)  # [3, 3] or [n_frames, 3, 3]
    positions = coords @ cells
    return stacked_envelope(numbers, (True,) * 3, positions, cells, frame_data)


def _trajectory_payload(trajectory: Any) -> dict[str, Any]:
    """Synced form of a trajectory: a ``matterviz-binary-v1`` envelope when the binary
    format can hold it (fixed species and order, numeric per-frame scalars,
    per-atom 3-vectors), else matterviz's JSON trajectory format, which also
    carries disordered sites, varying composition, string or tensor metadata.
    pymatgen Trajectory dicts (and Trajectories binary can't hold, as ``as_dict()``)
    sync as they are: matterviz reads them itself.
    """
    if is_binary_envelope(trajectory, "trajectory"):
        return trajectory
    is_pymatgen = has_class(trajectory, "pymatgen.core.trajectory.Trajectory")
    is_dict = isinstance(trajectory, dict)
    if is_pymatgen or (is_dict and trajectory.get("@class") == "Trajectory"):
        step = trajectory.time_step if is_pymatgen else trajectory.get("time_step")
        if step is not None and not (_is_number(step) and 0 < float(step) < np.inf):
            raise ValueError(f"time_step value must be finite and > 0, got {step!r}")
        result = _pymatgen_envelope(trajectory) if is_pymatgen else None
        if result is None:
            dct = trajectory.as_dict() if is_pymatgen else trajectory
            return normalize_plot_json(dct, "trajectory")
        if step is not None:
            result["time_step"] = {"value": float(step), "unit": "fs"}
    elif is_structure_like(trajectory):  # structure objects and dicts
        result = _frames_trajectory([trajectory])
    elif is_dict:
        frames = trajectory.get("frames")
        if (
            isinstance(frames, list | tuple)
            and frames
            and all(map(is_structure_like, frames))
        ):
            result = _frames_trajectory(frames, trajectory.get("metadata"))
        else:
            result = _complete_frames(trajectory)
    elif isinstance(trajectory, list | tuple):
        result = _frames_trajectory(trajectory)
    else:
        raise TypeError(
            f"Unsupported trajectory type: {type(trajectory)}. "
            "Expected list of structures, single structure, or trajectory dict."
        )
    if is_binary_envelope(result, "trajectory"):
        return result
    return normalize_plot_json(result, "trajectory")


class TrajectoryWidget(schema.TrajectoryWidget):
    """MatterViz widget for visualizing molecular dynamics and geometry optimization
    trajectories in Python notebooks.

    Accepts trajectory data directly (list of structures, dict with frames) or a
    ``data_url`` the frontend fetches and parses itself (XYZ/extXYZ, ASE .traj,
    XDATCAR, LAMMPS dump, pymatgen ``Trajectory`` JSON; ``.gz``/``.zip`` compressed).
    A binary ``trajectory`` holds ``memoryview`` buffers, so ``to_dict()`` isn't plain
    JSON (``json.dumps`` needs a ``default`` for them).

    ``trajectory`` is a dict with ``frames`` (structures as dicts or objects), a
    pymatgen ``Trajectory`` or its ``as_dict()``, a list of structures (pymatgen,
    ASE, PhonopyAtoms or structure dicts), or a list of ``{"structure": struct,
    "step": 10, "energy": 1.23, ...}`` dicts (``step``, else the frame index, is the
    plots' x axis; structure properties, ASE ``info`` and ASE calculator results add
    to the properties). MatterViz moves per-atom forces under a frame's
    ``force``/``forces`` key (or an ASE calculator's results) to site
    ``properties.force`` and adds ``force_max``/``force_norm`` to the frame
    metadata, as its file parsers do: plot series only, arrows scale to the site
    vectors' own maxima over the run. Six-component or 3x3 frame
    stresses travel as float64 ``frame_stress`` (order and units kept).
    Structure sequences and pymatgen Trajectories sync as a
    ``matterviz-binary-v1`` envelope when representable (custom bundles must
    support it), serialized trajectory dicts as JSON.

    Examples:
        Basic usage with a list of structures (here NaCl under strain):
        >>> import numpy as np
        >>> import matterviz as mv
        >>> from matterviz.interop import make_structure
        >>> species, coords = ["Na", "Cl"], [[0] * 3, [0.5] * 3]
        >>> trajectory_data = [
        ...     make_structure(np.eye(3) * a_len, species, coords)
        ...     for a_len in (5.5, 5.6, 5.7)
        ... ]
        >>> widget = mv.trajectory(trajectory=trajectory_data)

        With per-frame properties (scalars are plotted; per-atom ``forces`` of shape
        (n_sites, 3) are drawn as vectors with their max/RMS norms plotted):
        >>> forces = np.array([[0.1, 0, 0], [-0.1, 0, 0]])
        >>> trajectory_with_props = [
        ...     {"structure": trajectory_data[0], "energy": -1.23, "forces": forces},
        ...     {"structure": trajectory_data[1], "energy": -1.25, "forces": -forces},
        ... ]
        >>> widget = mv.trajectory(trajectory=trajectory_with_props)

        A pymatgen ``Trajectory`` (e.g. ``Trajectory.from_file("XDATCAR")``) syncs as
        binary arrays read from its coords and lattice (left unchanged) when
        representable, else as its ``as_dict()``.

        From a file the frontend fetches and parses (format from the name):
        >>> widget = mv.trajectory(data_url="path/to/trajectory.xyz")

        LAMMPS dumps only carry integer atom types; name them with atom_type_mapping:
        >>> widget = mv.trajectory(
        ...     data_url="path/to/dump.lammpstrj", atom_type_mapping={1: "Si", 2: "O"}
        ... )
    """

    trajectory = normalized_trait(_trajectory_payload)  # on every assignment
    # Two-way synced displayed frame. The viewer clamps it to the frames it has (so a
    # huge index shows the last one) and writes the frame shown back
    current_step_idx = JsonInt(0, min=0).tag(sync=True)

    step_labels = optional_trait(tl.Union, trait_types=[tl.Int(), tl.List()])


class MsdPlotWidget(schema.MsdPlotWidget):
    """Mean squared displacement over lag time, with the diffusion coefficients of an
    Einstein fit, per element and in total.

    ``trajectory`` takes what ``TrajectoryWidget`` does, evenly spaced in time. Wrapped
    positions are unwrapped. The time between frames comes from a pymatgen
    ``Trajectory``'s ``time_step`` or ``msd_options={"dt": 2, "time_unit": "fs"}``, else
    lags count frames. Other ``msd_options``: ``max_lag_fraction`` (default 0.5),
    ``max_lags``, ``remove_com_drift``. ``fit_options`` sets which part of
    the lags is fitted, e.g. ``{"start_fraction": 0.2, "end_fraction": 0.8}``.
    """

    trajectory = normalized_trait(_trajectory_payload)


class VacfPlotWidget(schema.VacfPlotWidget):
    """Velocity autocorrelation function and the vibrational density of states from its
    Fourier transform, per element and in total.

    ``trajectory`` takes what ``TrajectoryWidget`` does, evenly spaced in time.
    Velocities are read from the frames (ASE ``momenta``), else differentiated from the
    positions. Frequencies need the time between frames: a pymatgen ``Trajectory``'s
    ``time_step`` or ``vacf_options={"dt": 2, "time_unit": "fs"}``. Other
    ``vacf_options``: ``max_lag_fraction`` (default 0.5), ``max_lags``,
    ``velocity_source`` and ``vdos={"window": "hann", "frequency_unit": "THz"}``.
    ``panel`` shows only ``"vacf"`` or ``"vdos"`` instead of ``"both"``.
    """

    trajectory = normalized_trait(_trajectory_payload)
