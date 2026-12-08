"""Trajectory visualization widget for Jupyter notebooks."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import numpy as np
import traitlets as tl

from matterviz.interop import has_class, is_structure_like, structure_dict
from matterviz.widgets._binary import (
    BINARY_FORMAT,
    force_stats,
    frame_input,
    is_binary_envelope,
    site_vectors,
    stacked_envelope,
    trajectory_to_envelope,
)
from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._schema_traits import TrajectoryTraits
from matterviz.widgets._traits import (
    JsonInt,
    StructureVizTraits,
    checked_position,
    clamped_position,
    normalized_trait,
    optional_trait,
    validator,
)
from matterviz.widgets.base import MatterVizWidget


def _is_number(value: Any) -> bool:
    """Recognize real numeric scalars, including 0-d arrays and excluding booleans."""
    if isinstance(value, int):
        return not isinstance(value, bool)
    return (
        isinstance(value, (float, np.number, np.ndarray))
        and np.ndim(value) == 0
        and np.asarray(value).dtype.kind in "iuf"
    )


def n_frames(trajectory: Any) -> int | None:
    """Frame count of a ``trajectory`` trait value: a binary envelope, a ``{"frames":
    [...]}`` or pymatgen Trajectory dict or (mid-batch, before its validator ran) a
    sequence of frames. None when Python can't tell without converting it (None for
    a ``data_url`` trajectory, raw pymatgen Trajectories, iterators, which counting
    would consume).
    """
    if isinstance(trajectory, Mapping):
        if trajectory.get("format") == BINARY_FORMAT:
            positions = (trajectory.get("arrays") or {}).get("positions") or {}
            return (positions.get("shape") or [None])[0]  # the renderer reports gaps
        is_pymatgen = trajectory.get("@class") == "Trajectory"
        frames = trajectory.get("coords" if is_pymatgen else "frames")
        return len(frames) if isinstance(frames, list | tuple) else None
    return len(trajectory) if isinstance(trajectory, list | tuple) else None


def _attach_forces(frame: dict[str, Any], frame_idx: int) -> dict[str, Any]:
    """Move per-atom forces from frame metadata (``force`` or ``forces``) to each
    site's ``properties.force`` (MatterViz draws site vectors, not frame
    metadata ones) and record ``force_max``/``force_norm`` (max and RMS of the
    per-atom force norms, like matterviz's parsers) from the sites'
    ``force``/``forces`` vectors unless the metadata already has them. Returns
    a new frame; inputs are not mutated.

    Raises:
        ValueError: If both ``force`` and ``forces`` are given, or the forces are
            not an (n_sites, 3) array.
    """
    metadata = dict(frame.get("metadata") or {})
    sites = frame["structure"].get("sites", [])
    if "force" in metadata and "forces" in metadata:
        raise ValueError(
            f"trajectory frame {frame_idx} metadata has both 'force' and "
            "'forces'; keep one"
        )
    if (force_key := "forces" if "forces" in metadata else "force") in metadata:
        forces = np.asarray(metadata.pop(force_key), dtype=float)
        if forces.shape != (len(sites), 3):
            raise ValueError(
                f"trajectory frame {frame_idx} {force_key!r} must be per-atom with "
                f"shape (n_sites, 3) = ({len(sites)}, 3), got {forces.shape}"
            )
        sites = [
            {**site, "properties": {**site.get("properties", {}), "force": vec}}
            for site, vec in zip(sites, forces.tolist(), strict=True)
        ]
        frame = {**frame, "structure": {**frame["structure"], "sites": sites}}

    for key in ("force", "forces"):
        site_vecs = [site.get("properties", {}).get(key) for site in sites]
        if not sites or any(vec is None for vec in site_vecs):
            continue
        vectors = np.asarray(site_vecs, dtype=float)
        if vectors.shape != (len(sites), 3):
            raise ValueError(
                f"trajectory frame {frame_idx} site property {key!r} must be one "
                f"3-vector per site, got shape {vectors.shape}"
            )
        for name, value in force_stats(vectors).items():
            metadata.setdefault(name, float(value))
        break
    if metadata:
        return {**frame, "metadata": metadata}
    return {key: val for key, val in frame.items() if key != "metadata"}


def _complete_structure(structure: dict[str, Any]) -> dict[str, Any]:
    """Fill what matterviz's JSON reader does not default itself: a lattice
    ``matrix`` from cell parameters, ``{element, occu}`` species from bare symbols,
    site ``label`` and ``properties``. Schema errors are reported by the renderer.
    """
    completed = dict(structure)
    lattice = structure.get("lattice")
    cell_params = ("a", "b", "c", "alpha", "beta", "gamma")
    if (
        isinstance(lattice, dict)
        and "matrix" not in lattice
        and set(cell_params) <= lattice.keys()
    ):
        matrix = _lattice_from_parameters(*(float(lattice[key]) for key in cell_params))
        completed["lattice"] = {**lattice, "matrix": matrix.tolist()}
    sites = []
    for site_idx, site in enumerate(structure.get("sites", [])):
        species = [
            {"element": specie, "occu": 1.0}
            if isinstance(specie, str)
            else {"occu": 1.0, **specie}
            for specie in site.get("species", [])
        ]
        coords = {
            key: [float(coord) for coord in site[key]]
            for key in ("abc", "xyz")
            if key in site
        }
        element = species[0].get("element", "X") if species else "X"
        defaults = {"label": f"{element}{site_idx + 1}", "properties": {}}
        sites.append({**defaults, **site, **coords, "species": species})
    return {**completed, "sites": sites}


def _complete_frames(trajectory_data: dict[str, Any]) -> dict[str, Any]:
    """Complete every frame of a ``{"frames": [{"structure", "step"?, ...}]}``
    dict (structures as dicts or objects); ``step`` (x axis of the property
    plots) defaults to the frame index.

    Raises:
        TypeError: If there is no ``frames`` list.
        ValueError: If a frame is not a dict with a ``structure`` key.
    """
    if not isinstance(input_frames := trajectory_data.get("frames"), list | tuple):
        raise TypeError(
            f"trajectory dicts need a 'frames' list, got keys={list(trajectory_data)}"
        )
    if not input_frames:
        raise ValueError("trajectories need at least one frame")
    frames = []
    for frame_idx, frame in enumerate(input_frames):
        if not isinstance(frame, dict) or "structure" not in frame:
            keys = list(frame) if isinstance(frame, dict) else type(frame).__name__
            raise ValueError(
                f"trajectory frame {frame_idx} must be a structure or a dict with "
                f"a 'structure' key, got {keys}"
            )
        structure = frame["structure"]
        if not isinstance(structure, dict):
            structure = structure_dict(structure)
        completed = {
            **frame,
            "step": frame.get("step", frame_idx),
            "structure": _complete_structure(structure),
        }
        frames.append(_attach_forces(completed, frame_idx))
    return {**trajectory_data, "frames": frames}


def _lattice_from_parameters(
    a_len: float, b_len: float, c_len: float, alpha: float, beta: float, gamma: float
) -> np.ndarray:
    """Lattice matrix (vectors as rows, Å) of cell lengths and angles (degrees) in
    pymatgen's ``Lattice.from_parameters`` orientation: c along z, a in the xz plane.
    """
    alpha_r, beta_r, gamma_r = np.radians([alpha, beta, gamma])
    cos_gamma_star = (np.cos(alpha_r) * np.cos(beta_r) - np.cos(gamma_r)) / (
        np.sin(alpha_r) * np.sin(beta_r)
    )
    gamma_star = np.arccos(np.clip(cos_gamma_star, -1, 1))
    return np.array(
        [
            [a_len * np.sin(beta_r), 0.0, a_len * np.cos(beta_r)],
            [
                -b_len * np.sin(alpha_r) * np.cos(gamma_star),
                b_len * np.sin(alpha_r) * np.sin(gamma_star),
                b_len * np.cos(alpha_r),
            ],
            [0.0, 0.0, c_len],
        ]
    )


def _frames_trajectory(
    items: list[Any] | tuple[Any, ...], metadata: dict[str, Any]
) -> dict[str, Any]:
    """Convert a sequence of structures or ``{"structure", **props}`` dicts to a
    binary envelope, else a matterviz trajectory dict with one frame per item.
    """
    if not items:  # MatterViz needs a frame to show
        raise ValueError("trajectories need at least one frame")
    frames = [frame_input(item) for item in items]
    if envelope := trajectory_to_envelope(frames, metadata):
        return envelope
    json_frames: list[dict[str, Any]] = []
    for step_idx, (structure, properties) in enumerate(frames):
        frame = {"structure": structure, "step": properties.get("step", step_idx)}
        if properties:
            frame["metadata"] = properties
        json_frames.append(_attach_forces(frame, step_idx))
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
    from matterviz.formula import ELEMENTS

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
        result = _frames_trajectory([trajectory], {})
    elif is_dict:
        frames = trajectory.get("frames")
        if isinstance(frames, list) and frames and all(map(is_structure_like, frames)):
            metadata = trajectory.get("metadata")
            metadata = metadata if isinstance(metadata, dict) else {}
            result = _frames_trajectory(frames, metadata)
        else:
            result = _complete_frames(trajectory)
    elif isinstance(trajectory, list | tuple):
        result = _frames_trajectory(trajectory, {})
    else:
        raise TypeError(
            f"Unsupported trajectory type: {type(trajectory)}. "
            "Expected list of structures, single structure, or trajectory dict."
        )
    if is_binary_envelope(result, "trajectory"):
        return result
    return normalize_plot_json(result, "trajectory")


class TrajectoryWidget(StructureVizTraits, TrajectoryTraits, MatterVizWidget):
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
    to the properties). Per-atom forces under a
    frame's ``force``/``forces`` key (or an ASE calculator's results) move to
    site ``properties.force`` and add ``force_max``/``force_norm`` to the frame
    metadata, as matterviz's own parsers do. Six-component or 3x3 frame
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
    # Two-way synced displayed frame, in range of the frames (replacing the trajectory
    # with a shorter one clamps it to the last frame)
    current_step_idx = JsonInt(0).tag(sync=True)

    # Layout
    layout = tl.CaselessStrEnum(
        ["auto", "horizontal", "vertical"], default_value="auto"
    ).tag(sync=True)
    # Visible panes; "auto" hides visually flat plots. Two-way synced.
    # Plot pane content, independent of display_mode. Two-way synced.
    # Data inspector sidebar (frame attributes, per-frame and per-atom tables), closed
    # by default. Two-way synced, so toggling it in the viewer reads back.

    step_labels = optional_trait(tl.Union, trait_types=[tl.Int(), tl.List()])

    _positional_traits = ("trajectory",)

    @validator("current_step_idx")
    def _check_step_idx(self, proposal: dict[str, Any]) -> int:
        """Reject steps beyond the frames (clamping frontend ones)."""
        n_steps = n_frames(self.trajectory)
        return checked_position(
            self, "current_step_idx", proposal["value"], n_steps, "frames"
        )

    @tl.observe("trajectory")
    def _clamp_step_idx(self, change: dict[str, Any]) -> None:
        """Move the step to the last frame of a shorter new trajectory."""
        self.current_step_idx = clamped_position(
            self.current_step_idx, n_frames(change["new"])
        )
