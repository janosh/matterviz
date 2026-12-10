"""Phonon density of states plots (with element/site projections), phonopy band
structure and DOS conversion to pymatgen-layout dicts, and phonon database docs.
Plot band structures with BandStructureWidget or BandsAndDosWidget, which take
pymatgen and phonopy objects directly.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, fields
from typing import TYPE_CHECKING, Any, Literal

import numpy as np

from matterviz.interop import has_class, structure_dict
from matterviz.structures import site_symbols
from matterviz.widgets._normalize import PHONOPY_DOS
from matterviz.widgets.dos import DosWidget


if TYPE_CHECKING:
    from typing import Self

    from numpy.typing import NDArray

    from matterviz.typing import AnyDos


_NAC_DYNMAT = "phonopy.harmonic.dynamical_matrix.DynamicalMatrixNAC"


def _phonon_dos_dict(frequencies: Any, densities: Any) -> dict[str, Any]:
    """Pymatgen ``PhononDos.as_dict()`` layout (frequencies in THz)."""
    return {
        "@module": "pymatgen.phonon.dos",
        "@class": "PhononDos",
        "frequencies": np.asarray(frequencies, dtype=float).tolist(),
        "densities": np.asarray(densities, dtype=float).tolist(),
    }


def phonopy_bands_dict(band_structure: Any) -> dict[str, Any]:
    """Pymatgen ``PhononBandStructureSymmLine.as_dict()`` layout of a phonopy
    ``BandStructure`` (``Phonopy.band_structure`` after ``run_band_structure``):
    the q-points of all paths concatenated, ``bands`` as [n_bands][n_qpoints] in
    THz, the reciprocal lattice with pymatgen's 2π factor, ``labels_dict`` from
    phonopy's path-end labels (the first q-point of a repeated label wins), one
    ``branches`` entry per phonopy path (so unlabeled path breaks stay breaks) and the
    primitive cell as ``structure``. Eigendisplacements are left out (MatterViz
    doesn't draw them).
    """
    # phonopy keeps the primitive cell and dynamical matrix only as private attributes
    cell = band_structure._cell  # ruff: ignore[private-member-access]
    qpoints = np.concatenate(band_structure.qpoints)
    bounds = np.cumsum([0, *(len(path) for path in band_structure.qpoints)])
    labels_dict: dict[str, list[float]] = {}
    branches: list[dict[str, Any]] = []
    # one label per path end, shared where a path continues the previous one
    label_iter = iter(band_structure.labels or [])
    start_label = next(label_iter, "")
    for path_idx, connected in enumerate(band_structure.path_connections):
        end_label = next(label_iter, "")
        start_idx, end_idx = int(bounds[path_idx]), int(bounds[path_idx + 1]) - 1
        for label, q_idx in ((start_label, start_idx), (end_label, end_idx)):
            if label:
                labels_dict.setdefault(label, qpoints[q_idx].tolist())
        name = f"{start_label or '?'}-{end_label or '?'}"
        branches.append({"start_index": start_idx, "end_index": end_idx, "name": name})
        start_label = end_label if connected else next(label_iter, "")
    lattice = np.asarray(cell.cell, dtype=float)
    return {
        "@module": "pymatgen.phonon.bandstructure",
        "@class": "PhononBandStructureSymmLine",
        "lattice_rec": {"matrix": (2 * np.pi * np.linalg.inv(lattice).T).tolist()},
        "qpoints": qpoints.tolist(),
        "bands": np.concatenate(band_structure.frequencies).T.tolist(),
        "labels_dict": labels_dict,
        "branches": branches,
        "has_nac": has_class(band_structure._dynamical_matrix, _NAC_DYNMAT),  # ruff: ignore[private-member-access]
        "structure": structure_dict(cell),
    }


def phonopy_dos_dict(dos: Any) -> dict[str, Any]:
    """Pymatgen ``PhononDos.as_dict()`` layout of a phonopy ``TotalDos`` or of a
    ``Phonopy`` object after ``run_total_dos``, ``CompletePhononDos`` layout (site
    projections in ``pdos``, the primitive cell as ``structure``) when
    ``run_projected_dos`` ran on the same frequency points too (summing the x, y and
    z rows of ``xyz_projection=True`` per atom).

    Raises:
        ValueError: If a Phonopy object has no total DOS, or its total and
            projected DOS have different frequency points.
    """
    if not has_class(dos, "phonopy.api_phonopy.Phonopy"):  # TotalDos
        return _phonon_dos_dict(dos.frequency_points, dos.dos)
    if (total := dos.total_dos) is None:
        raise ValueError(
            "the Phonopy object has no total DOS: call run_total_dos first"
        )
    dct = _phonon_dos_dict(total.frequency_points, total.dos)
    if (projected := dos.projected_dos) is None:
        return dct
    if not np.array_equal(projected.frequency_points, total.frequency_points):
        raise ValueError(
            "the Phonopy object's total and projected DOS have different frequency "
            "points"
        )
    pdos = np.asarray(projected.projected_dos, dtype=float)
    # xyz_projection=True gives one row per atom and axis: sum each atom's 3 rows
    pdos = pdos.reshape(len(dos.primitive), -1, pdos.shape[-1]).sum(axis=1)
    return dct | {
        "@class": "CompletePhononDos",
        "pdos": pdos.tolist(),
        "structure": structure_dict(dos.primitive),
    }


def _decode_monty_array(value: Any) -> Any:
    """Numpy array of a monty-encoded real array dict, other values unchanged."""
    if isinstance(value, Mapping) and value.get("@module") == "numpy":
        return np.asarray(value["data"], dtype=value["dtype"])
    return value


@dataclass
class PhononDBDoc:
    """Phonon database document: structure, phonon band structure and DOS as
    pymatgen-layout dicts (``as_dict()`` of pymatgen's Structure,
    PhononBandStructureSymmLine and PhononDos), plus thermal properties.
    """

    structure: dict[str, Any]
    phonon_bandstructure: dict[str, Any]
    phonon_dos: dict[str, Any]
    free_energies: list[float]  # vibrational part of free energies per formula unit
    internal_energies: list[float]  # vibrational part of internal energies per f.u.
    heat_capacities: list[float]
    entropies: list[float]
    temps: list[float] | None = None
    # whether imaginary modes are present in the BS
    has_imaginary_modes: bool | None = None
    primitive: dict[str, Any] | None = None
    supercell: NDArray[np.int64] | None = None  # 3x3 matrix
    # non-analytical corrections based on Born charges
    nac_params: dict[str, Any] | None = None
    thermal_displacement_data: dict[str, Any] | None = None
    mp_id: str | None = None  # material ID
    formula: str | None = None  # chemical formula

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Self:
        """Doc of a JSON-loaded pymatgen/monty dict: pymatgen objects stay dicts,
        monty-encoded arrays (``supercell``) become numpy arrays. Keys outside this
        schema (database metadata) are ignored.
        """
        return cls(
            **{
                field.name: _decode_monty_array(data[field.name])
                for field in fields(cls)
                if field.name in data
            }
        )


def _dos_input_dict(dos: Any, label: str) -> dict[str, Any]:
    """pymatgen-layout (Complete)PhononDos dict of a DOS input.

    Raises:
        TypeError: For unsupported DOS inputs.
    """
    if isinstance(dos, Mapping):
        dct = dos
    elif has_class(dos, *PHONOPY_DOS):
        dct = phonopy_dos_dict(dos)
    elif has_class(dos, "pymatgen.phonon.dos.PhononDos"):
        dct = dos.as_dict()
    else:
        dct = {}
    if not {"frequencies", "densities"} <= dct.keys():
        raise TypeError(
            "phonon_dos takes pymatgen PhononDos or CompletePhononDos, phonopy "
            "TotalDos or Phonopy objects, or their dicts with 'frequencies' and "
            f"'densities', got {type(dos).__name__} for key {label!r}"
        )
    return dict(dct)


def phonon_dos(
    doses: AnyDos | Mapping[str, AnyDos],
    *,
    stack: bool = False,
    sigma: float = 0,
    normalize: Literal["max", "sum", "integral"] | None = None,
    project: Literal["element", "site"] | None = None,
    show_total: bool = True,
    **kwargs: Any,
) -> DosWidget:
    """Plot one or several (overlaid) phonon densities of states.

    Args:
        doses (AnyDos | Mapping[str, AnyDos]): pymatgen PhononDos or
            CompletePhononDos, phonopy TotalDos or Phonopy (after run_total_dos),
            their pymatgen-layout dicts, or a dict mapping legend labels to them.
        stack (bool): Whether to plot the DOS as a stacked area graph. Defaults to
            False.
        sigma (float): Standard deviation in THz of the Gaussian smearing MatterViz
            applies. Defaults to 0 (no smearing).
        normalize ("max" | "sum" | "integral" | None): Normalization mode MatterViz
            applies to each DOS. Defaults to None.
        project ("element" | "site" | None): Decompose each site-projected DOS
            (pymatgen CompletePhononDos or its dict, phonopy after run_total_dos and
            run_projected_dos on one mesh) into per-element or per-site partial DOS
            (sites labeled by symbol and 1-based index, e.g. ``Na1``, like
            coordination plots). Defaults to None (total DOS only).
        show_total (bool): When projecting, also plot each total DOS (labeled
            ``Total``). Defaults to True.
        **kwargs: Passed to DosWidget, e.g. ``orientation``, ``show_legend`` or
            ``style``.

    Returns:
        DosWidget: MatterViz density of states plot.

    Raises:
        ValueError: If doses is empty, project is invalid, or stacking a
            projection would also stack its total or several DOS onto each other,
            or stacked DOS have different frequency grids.
        TypeError: If a DOS is unsupported or project is set for a DOS without site
            projections.
        TraitError: If normalize is invalid.
    """
    if project not in (None, "element", "site"):
        raise ValueError(f"Invalid {project=}, must be 'element' or 'site'")
    # a single DOS dict holds densities, a {label: dos} mapping DOS
    is_labeled = isinstance(doses, Mapping) and "densities" not in doses
    raw_doses = dict(doses) if is_labeled else {"": doses}
    if not raw_doses:
        raise ValueError("Empty DOS dict")
    if stack and project and (show_total or len(raw_doses) > 1):
        # MatterViz stacks every curve onto one running sum
        raise ValueError(
            f"stack=True with {project=} needs show_total=False and a single DOS, "
            f"got {show_total=} and {len(raw_doses)} DOS"
        )

    dos_dict: dict[str, dict[str, Any]] = {}
    for label, raw_dos in raw_doses.items():
        dct = _dos_input_dict(raw_dos, label)
        freqs = dct["frequencies"]
        total = _phonon_dos_dict(freqs, dct["densities"])
        if project is None:
            dos_dict[label] = total
            continue
        pdos = dct.get("pdos")  # list or array: no truthiness test
        if pdos is None or len(pdos) == 0 or not dct.get("structure"):
            raise TypeError(
                f"project={project!r} needs a DOS with site projections (pymatgen "
                "CompletePhononDos, phonopy after run_total_dos and "
                "run_projected_dos on one mesh), got "
                f"{type(raw_dos).__name__} for key {label!r}"
            )
        symbols = site_symbols(dct["structure"])
        site_doses = zip(symbols, np.asarray(pdos, dtype=float), strict=True)
        projected: dict[str, NDArray[np.float64]] = {}
        for site_idx, (symbol, densities) in enumerate(site_doses, start=1):
            if project == "site":
                projected[f"{symbol}{site_idx}"] = densities
            else:  # element: sum of its sites, in order of first appearance
                projected[symbol] = projected.get(symbol, 0) + densities
        prefix = f"{label} - " if label else ""
        dos_dict |= {
            f"{prefix}{key}": _phonon_dos_dict(freqs, densities)
            for key, densities in projected.items()
        }
        if show_total:
            dos_dict[f"{prefix}Total"] = total
    # an unlabeled single DOS is passed as itself so MatterViz shows no legend entry
    return DosWidget(
        doses=dos_dict[""] if list(dos_dict) == [""] else dos_dict,
        stack=stack,
        sigma=sigma,
        normalize=normalize,
        **kwargs,
    )
