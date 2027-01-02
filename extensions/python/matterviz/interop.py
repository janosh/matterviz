"""Structures of other libraries as the pymatgen-layout dicts MatterViz reads.

pymatgen objects serialize themselves (``as_dict()``); ASE ``Atoms`` and phonopy
``PhonopyAtoms`` are converted here; dicts with a ``sites`` list pass through.
Nothing here imports those libraries: objects are recognized by class name.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from typing import Any

import numpy as np

from matterviz.formula import ELEMENTS, parse_species_key, round_amount


_PYMATGEN_STRUCTURES = (
    "pymatgen.core.structure.IStructure",
    "pymatgen.core.structure.IMolecule",
)
_ASE_ATOMS = ("ase.atoms.Atoms",)
_PHONOPY_ATOMS = ("phonopy.structure.atoms.PhonopyAtoms",)


def has_class(obj: Any, *dotted_names: str) -> bool:
    """Whether ``obj`` is an instance of a class named ``module.QualName`` (or a
    subclass of one), without importing that class's library.
    """
    names = set(dotted_names)
    return any(
        f"{cls.__module__}.{cls.__qualname__}" in names for cls in type(obj).__mro__
    )


def is_structure_dict(obj: Any) -> bool:
    """Whether ``obj`` is a pymatgen-layout structure or molecule dict."""
    return isinstance(obj, Mapping) and isinstance(obj.get("sites"), list | tuple)


def is_structure_like(obj: Any) -> bool:
    """Whether ``obj`` is a pymatgen Structure/Molecule, ASE Atoms, PhonopyAtoms or
    a structure dict.
    """
    return is_structure_dict(obj) or has_class(
        obj, *_PYMATGEN_STRUCTURES, *_ASE_ATOMS, *_PHONOPY_ATOMS
    )


def lattice_dict(matrix: Any, pbc: Any = (True, True, True)) -> dict[str, Any]:
    """pymatgen-layout lattice dict (vectors as rows, in Å) with its parameters."""
    matrix = np.asarray(matrix, dtype=float).reshape(3, 3)
    lengths = np.linalg.norm(matrix, axis=1)

    def angle(idx_1: int, idx_2: int) -> float:
        cos = matrix[idx_1] @ matrix[idx_2] / (lengths[idx_1] * lengths[idx_2])
        return float(np.degrees(np.arccos(np.clip(cos, -1, 1))))

    return {
        "matrix": matrix.tolist(),
        "pbc": [bool(flag) for flag in np.broadcast_to(pbc, 3)],
        "a": float(lengths[0]),
        "b": float(lengths[1]),
        "c": float(lengths[2]),
        "alpha": angle(1, 2),
        "beta": angle(0, 2),
        "gamma": angle(0, 1),
        "volume": float(abs(np.linalg.det(matrix))),
    }


def _sites_dict(
    symbols: list[str],
    cart_coords: np.ndarray,
    lattice: np.ndarray | None,
    site_props: Mapping[str, np.ndarray],
    species: list[list[dict[str, Any]]] | None = None,
) -> list[dict[str, Any]]:
    """Site dicts, with fractional coordinates given a lattice: fully occupied by
    their symbol unless ``species`` lists each site's elements and occupancies.
    """
    frac_coords = (
        np.linalg.solve(lattice.T, cart_coords.T).T if lattice is not None else None
    )
    prop_rows = {}
    for key, values in site_props.items():
        prop_rows[key] = values.tolist()
        if values.dtype.kind == "f":  # sites with NaN lack the property
            finite = np.isfinite(values).all(axis=tuple(range(1, values.ndim)))
            for idx in np.flatnonzero(~finite):
                prop_rows[key][idx] = None
    sites = []
    for idx, symbol in enumerate(symbols):
        site: dict[str, Any] = {
            "species": species[idx] if species else [{"element": symbol, "occu": 1}],
            "xyz": cart_coords[idx].tolist(),
            "label": symbol,
            "properties": {
                key: rows[idx]
                for key, rows in prop_rows.items()
                if rows[idx] is not None
            },
        }
        if frac_coords is not None:
            site["abc"] = frac_coords[idx].tolist()
        sites.append(site)
    return sites


# per-atom arrays ASE keeps itself: read through getters or not site properties
_ASE_ARRAYS = {"numbers", "positions", "initial_magmoms", "initial_charges", "momenta"}
_ASE_ARRAYS |= {"masses", "tags", "spacegroup_kinds"}


def _ase_dict(atoms: Any) -> dict[str, Any]:
    """Structure dict of ASE Atoms: a crystal if any axis is periodic or the cell is
    set, else a molecule. Per-atom magnetic moments, charges and velocities (in
    Å/fs) become site properties (when nonzero), as do masses other than the standard
    ones (isotopes) and the per-atom arrays that are not ASE's own
    (``atoms.set_array``, columns of an extended XYZ file), and ``atoms.info`` the
    structure's properties.

    Raises:
        ValueError: For a periodic cell without volume, e.g. slabs, 2D sheets and
            nanotubes from ASE builders, whose non-periodic cell vectors are zero.
    """
    cell = np.asarray(atoms.cell[:], dtype=float)
    if not np.isfinite(cell).all():
        raise ValueError(f"ASE Atoms have a non-finite lattice: {cell.tolist()}")
    pbc = np.asarray(atoms.pbc, dtype=bool)
    has_volume = abs(np.linalg.det(cell)) > 1e-12
    if pbc.any() and not has_volume:
        zero_axes = [
            axis for axis, vec in zip("abc", cell, strict=True) if not any(vec)
        ]
        got = f"zero cell vectors {zero_axes}" if zero_axes else f"cell {cell.tolist()}"
        raise ValueError(
            f"ASE Atoms with pbc={pbc.tolist()} need a cell with volume, got {got}: "
            "add vacuum along non-periodic axes, e.g. atoms.center(vacuum=10, axis=2)"
        )
    has_cell = bool(pbc.any() or has_volume)
    site_props: dict[str, np.ndarray] = {}
    for key, getter in (
        ("magmom", "get_initial_magnetic_moments"),
        ("charge", "get_initial_charges"),
        ("velocity", "get_velocities"),
    ):
        values = getattr(atoms, getter)()
        if values is not None and np.any(values):
            site_props[key] = np.asarray(values)
    if "velocity" in site_props:  # ASE's internal time unit to Å/fs
        from ase.units import fs

        site_props["velocity"] = site_props["velocity"] * fs
    if "masses" in atoms.arrays:
        from ase.data import atomic_masses

        masses = atoms.get_masses()
        if (masses != atomic_masses[atoms.numbers]).any():
            site_props["mass"] = masses
    site_props |= {
        key: values for key, values in atoms.arrays.items() if key not in _ASE_ARRAYS
    }
    positions = np.asarray(atoms.positions, dtype=float)
    # ASE's CIF reader keeps partial occupancies beside the atoms, which hold only each
    # site's main element: {kind: {element: occupancy}} and each atom's kind. Neither
    # follows atoms given another element later, which are that element alone
    info = dict(atoms.info)
    kinds = atoms.arrays.get("spacegroup_kinds")
    species = None
    if kinds is not None and "occupancy" in info:
        occupancies = info.pop("occupancy")
        species = []
        for symbol, kind in zip(atoms.symbols, kinds, strict=True):
            site_occu = occupancies[str(kind)]
            site_occu = site_occu if symbol in site_occu else {symbol: 1}
            species.append(
                [{"element": elem, "occu": occu} for elem, occu in site_occu.items()]
            )
    out: dict[str, Any] = {
        "sites": _sites_dict(
            list(atoms.get_chemical_symbols()),
            positions,
            cell if has_cell else None,
            site_props,
            species,
        ),
        # ASE's CIF reader and spacegroup.crystal store a Spacegroup object
        "properties": {
            key: val.no
            if has_class(val, "ase.spacegroup.spacegroup.Spacegroup")
            else val
            for key, val in info.items()
        },
    }
    if has_cell:
        out["lattice"] = lattice_dict(cell, pbc)
    return out


def _phonopy_dict(atoms: Any) -> dict[str, Any]:
    """Structure dict of a PhonopyAtoms (always periodic), with its magnetic moments
    as site ``magmom`` properties when set.
    """
    cell = np.asarray(atoms.cell, dtype=float)
    frac_coords = np.asarray(atoms.scaled_positions, dtype=float)
    magmoms = getattr(atoms, "magnetic_moments", None)
    site_props = {} if magmoms is None else {"magmom": np.asarray(magmoms)}
    return {
        "lattice": lattice_dict(cell),
        "sites": _sites_dict(list(atoms.symbols), frac_coords @ cell, cell, site_props),
        "properties": {},
    }


def make_structure(
    lattice: Any,
    species: Any,
    coords: Any,
    *,
    cartesian: bool = False,
    pbc: Any = (True, True, True),
    properties: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Structure dict of a crystal: lattice vectors as rows (Å), one species per
    site (an element symbol, a charged species like ``Fe2+`` or an
    ``{species: occupancy}`` mapping for disordered sites) and fractional (or,
    with ``cartesian``, Cartesian) coordinates.

    Raises:
        ValueError: If species and coordinates differ in length or a species is
            not an element symbol with an optional charge.
    """
    lattice_mat = np.asarray(lattice, dtype=float).reshape(3, 3)
    coords_arr = np.asarray(coords, dtype=float).reshape(-1, 3)
    species = list(species)
    if len(species) != len(coords_arr):
        raise ValueError(f"got {len(species)} species for {len(coords_arr)} sites")
    if cartesian:
        coords_arr = np.linalg.solve(lattice_mat.T, coords_arr.T).T
    sites = []
    for spec, frac in zip(species, coords_arr, strict=True):
        occu = {spec: 1} if isinstance(spec, str) else dict(spec)
        site_species = []
        for key, amount in occu.items():
            elem, oxi = parse_species_key(key)
            entry = {"element": elem, "occu": amount}
            site_species.append(
                entry if oxi is None else {**entry, "oxidation_state": oxi}
            )
        sites.append(
            {
                "species": site_species,
                "abc": frac.tolist(),
                "xyz": (frac @ lattice_mat).tolist(),
                "label": ",".join(occu),
                "properties": {},
            }
        )
    return {
        "lattice": lattice_dict(lattice_mat, pbc),
        "sites": sites,
        "properties": dict(properties or {}),
    }


def _completed_cell(cell: np.ndarray) -> np.ndarray:
    """Cell with unit normals to the others in place of zero vectors (the c of a 2D
    sheet), as MatterViz's ``complete_lattice_matrix`` does.
    """
    cell = cell.copy()
    zero_axes = [axis for axis in range(3) if np.linalg.norm(cell[axis]) < 1e-10]
    if len(zero_axes) == 2:
        axis = 3 - sum(zero_axes)
        direction = cell[axis] / np.linalg.norm(cell[axis])
        seed = np.eye(3)[int(abs(direction[0]) >= 0.9)]  # not parallel to direction
        normal = np.cross(direction, seed)
        cell[axis - 2] = normal / np.linalg.norm(normal)
        zero_axes = [(axis + 2) % 3]
    if len(zero_axes) == 1:
        (axis,) = zero_axes
        normal = np.cross(cell[axis - 2], cell[axis - 1])
        if (length := np.linalg.norm(normal)) >= 1e-10:  # else the others are parallel
            cell[axis] = normal / length
    return cell


def _completed(struct: Mapping[str, Any]) -> dict[str, Any]:
    """Structure dict with what MatterViz derives for JSON files too: a lattice without
    ``pbc`` is periodic, zero cell vectors become unit normals to the others, and each
    site's ``abc`` and ``xyz`` follow from one another.
    """
    filled = {**struct, "sites": [*struct["sites"]]}
    lattice, sites = struct.get("lattice"), filled["sites"]
    needed = {"abc", "xyz"} if lattice else {"xyz"}
    for idx, site in enumerate(sites):
        if not needed & site.keys():
            raise ValueError(f"sites[{idx}] needs {' or '.join(sorted(needed))}")
    if not lattice:
        return filled
    pbc = lattice.get("pbc", [True, True, True])
    filled["lattice"] = {**lattice, "pbc": pbc}
    given_cell = np.asarray(lattice["matrix"], dtype=float)
    cell = _completed_cell(given_cell)
    if (cell != given_cell).any():
        filled["lattice"] = lattice_dict(cell, pbc)
    for key, given in (("xyz", "abc"), ("abc", "xyz")):
        lacking = [idx for idx, site in enumerate(sites) if key not in site]
        if not lacking:
            continue
        if key == "abc" and abs(np.linalg.det(cell)) < 1e-12:
            raise ValueError(
                f"sites[{lacking[0]}] needs abc: lattice {cell.tolist()} has no volume"
            )
        coords = np.array([sites[idx][given] for idx in lacking], dtype=float)
        rows = coords @ (cell if key == "xyz" else np.linalg.inv(cell))
        for idx, row in zip(lacking, rows.tolist(), strict=True):
            sites[idx] = {**sites[idx], key: row}
    return filled


def structure_dict(obj: Any) -> dict[str, Any]:
    """pymatgen-layout dict (MatterViz's JSON structure format) of a structure-like
    object: pymatgen's own ``as_dict()``, a conversion of ASE ``Atoms`` or
    ``PhonopyAtoms``, or a structure dict, completed where ``pbc``, ``abc`` or
    ``xyz`` are left out.

    Raises:
        TypeError: If ``obj`` is not structure-like, e.g. a dict without a sites
            list.
        ValueError: If a site has no usable coordinates.
    """
    if is_structure_dict(obj):
        return _completed(obj)
    if has_class(obj, *_PYMATGEN_STRUCTURES):
        return obj.as_dict()
    if has_class(obj, *_ASE_ATOMS):
        return _ase_dict(obj)
    if has_class(obj, *_PHONOPY_ATOMS):
        return _phonopy_dict(obj)
    if isinstance(obj, Mapping):
        raise TypeError(
            "structure dicts need a 'sites' list (e.g. from Structure.as_dict()), "
            f"got keys={sorted(obj)}"
        )
    raise TypeError(
        "Expected a pymatgen Structure/Molecule, ASE Atoms, PhonopyAtoms or a "
        f"structure dict with a sites list, got {type(obj).__name__}"
    )


def site_occupancies(struct: Mapping[str, Any]) -> list[dict[str, float]]:
    """``{element: occupancy}`` of each site of a structure dict, summing species
    of one element in different oxidation states. Vacant sites map to ``{}``.

    Raises:
        ValueError: For species that are not elements, like pymatgen DummySpecies,
            or occupancies that are not finite numbers >= 0, which MatterViz rejects
            too.
    """
    occupancies = []
    for site in struct["sites"]:
        occu: dict[str, float] = {}
        for species in site["species"]:
            element = species["element"]
            if element not in ELEMENTS:
                raise ValueError(
                    f"{element} is not an element (pymatgen DummySpecies are not "
                    "supported)"
                )
            amount = species.get("occu", 1)
            if isinstance(amount, bool) or not (
                isinstance(amount, int | float | np.number)
                and math.isfinite(amount)
                and amount >= 0
            ):
                raise ValueError(
                    f"occu must be a finite number >= 0, got {amount!r} for {element}"
                )
            occu[element] = occu.get(element, 0) + amount
        occupancies.append(occu)
    return occupancies


def structure_composition(struct: Mapping[str, Any]) -> dict[str, float]:
    """``{element: amount}`` of a structure dict, in order of first appearance,
    rounded to 12 significant digits like parsed formulas, zero-occupancy species
    left out.
    """
    composition: dict[str, float] = {}
    for occu in site_occupancies(struct):
        for element, amount in occu.items():
            composition[element] = composition.get(element, 0) + amount
    # summed partial occupancies carry float noise (0.1 + 0.2 sites)
    return {
        elem: round_amount(amount) for elem, amount in composition.items() if amount
    }


def is_periodic(struct: Mapping[str, Any]) -> bool:
    """Whether a structure dict has a lattice periodic along a, b and c."""
    lattice = struct.get("lattice")
    return lattice is not None and all(lattice.get("pbc", (True, True, True)))


def check_periodic(struct_dicts: Mapping[Any, Mapping[str, Any]], need: str) -> None:
    """Raise for structure dicts not periodic along a, b and c (molecules, slabs, ASE
    Atoms with the default pbc=False), ``need`` naming what requires periodicity,
    e.g. "XRD needs".

    Raises:
        TypeError: Naming the non-periodic structures' keys.
    """
    if non_periodic := [
        key for key, struct in struct_dicts.items() if not is_periodic(struct)
    ]:
        raise TypeError(
            f"{need} structures periodic along a, b and c, got {non_periodic} (set "
            "atoms.pbc = True for ASE Atoms of a crystal)"
        )
