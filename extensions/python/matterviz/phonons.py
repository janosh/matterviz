"""Phonopy band structures and DOS as pymatgen-layout dicts, the form in which
BandStructureWidget, DosWidget and BandsAndDosWidget plot phonopy objects.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from matterviz.interop import has_class, structure_dict


_NAC_DYNMAT = "phonopy.harmonic.dynamical_matrix.DynamicalMatrixNAC"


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
    """Pymatgen ``PhononDos.as_dict()`` layout (frequencies in THz) of a phonopy
    ``TotalDos`` or of a ``Phonopy`` object after ``run_total_dos``,
    ``CompletePhononDos`` layout (site projections in ``pdos``, the primitive cell
    as ``structure``) when ``run_projected_dos`` ran on the same frequency points
    too (summing the x, y and z rows of ``xyz_projection=True`` per atom).

    Raises:
        ValueError: If a Phonopy object has no total DOS, or its total and
            projected DOS have different frequency points.
    """
    is_phonopy = has_class(dos, "phonopy.api_phonopy.Phonopy")
    if (total := dos.total_dos if is_phonopy else dos) is None:
        raise ValueError(
            "the Phonopy object has no total DOS: call run_total_dos first"
        )
    dct = {
        "@module": "pymatgen.phonon.dos",
        "@class": "PhononDos",
        "frequencies": np.asarray(total.frequency_points, dtype=float).tolist(),
        "densities": np.asarray(total.dos, dtype=float).tolist(),
    }
    if not is_phonopy or (projected := dos.projected_dos) is None:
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
