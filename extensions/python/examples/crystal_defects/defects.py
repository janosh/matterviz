"""Generating and studying crystal defects, a marimo notebook.

Open with `marimo edit --sandbox defects.py`, or run all cells with
`uv run defects.py`. For Jupyter, convert it with
`marimo export ipynb defects.py -o defects.ipynb`.
"""

# marimo generates cells as `def _(...):` with injected args and `_`-prefixed cell-local
# names, which these rules can't tell apart from real code:
# ruff: file-ignore[unannotated-parameter, missing-return-annotation-for-private-function]
# ruff: file-ignore[non-lowercase-parameter-name, non-lowercase-variable-in-function]
# ruff: file-ignore[used-dummy-variable]
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "joblib",
#   "marimo",
#   "matscipy", # installs scipy, which is imported too
#   "mattersim", # installs ase and torch, which are imported too
#   "matterviz>=0.12",
#   "moyopy",
#   "numpy",
#   "pandas",
#   "torch<2.16", # which removes torch.jit.script, used by mattersim's torch-geometric
# ]
#
# [tool.marimo.runtime]
# on_cell_change = "lazy" # an edit only marks the cells it affects as stale
# ///

import marimo


__generated_with = "0.26.1"
app = marimo.App(width="medium")

with app.setup:
    import itertools
    import math
    from collections import Counter

    import marimo as mo
    import numpy as np
    import pandas as pd
    import torch
    from curation import (
        LABELS,
        bulk_library,
        colored_by,
        cubic,
        defect_centered,
        defect_names,
        environment_descriptors,
        explorer,
        fit_projection,
        geometry_checks,
        isotropy,
        matched_distance,
        mlip_screen,
        nearest_distance,
        perturbed,
        point_group,
        relax,
        select_by_coverage,
        site_occupancy,
        unique_environments,
        write_extxyz,
    )
    from defect_builders import (
        DISLOCATIONS,
        ELASTIC_CONSTANTS,
        FAMILIES,
        GRAIN_BOUNDARIES,
        MIN_CHARGE_GAP,
        TWIN_PLANES,
        bond_factors,
        dislocation_quadrupoles,
        distorted,
        grain_boundaries,
        point_defects,
        polarons,
        smaller_supercells,
        smaller_vacancies,
        stacking_faults,
        supercell,
    )
    from joblib import Parallel, delayed
    from mattersim.forcefield import MatterSimCalculator
    from scipy.spatial import KDTree

    import matterviz as mv
    from matterviz.utils import element_data


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    # Generating and studying crystal defects
    Point defects, defect complexes, stacking faults, grain boundaries and dislocations
    in a library of bulk crystals: built, filtered for validity, picked for how unlike
    the perfect crystals their atomic environments are, relaxed a few steps with an
    MLIP, checked for still being the defects they were built as, perturbed, charged
    where the crystal has a band gap and screened for DFT. Electrons and holes trapped
    in otherwise perfect crystals (polarons), vacancies in smaller cells and the perfect
    crystals themselves join them. The second half looks at what came out: which defects
    each kind of crystal hosts, how far from bulk each atom is, how much of its cell a
    defect changes, single defects up close, and scatter plots of the set whose points
    open their structure in a viewer on a click.

    As it stands the notebook makes about 1600 structures from 51 curated crystals, 40 %
    of them charged, in about 15 minutes on a laptop. More crystals in `CRYSTALS` of
    `curation.py` and a larger `N_SELECT` scale it up. Every structure is a periodic
    cell without a free surface and small enough for DFT.
    """)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Limits
    Every number a structure is held to, in one place. The atom limit keeps each cell
    affordable in DFT, the distance and force limits drop structures too far from any
    minimum to be worth a calculation, and the novelty limit drops cells too small to
    hold the defect they are named after.
    """)


@app.cell
def _():
    MAX_ATOMS = 200  # largest cell the DFT settings can afford
    MAX_FORCE = 10  # eV/Å: structures with a larger MLIP force are dropped
    # closest allowed pair distance over its covalent radii sum, relative to the same
    # ratio in the perfect crystal (W-W bonds are 0.85 of the radii sum)
    MIN_DIST_RATIO = 0.75
    # the same for a defect as built, before the MLIP has moved crowded atoms apart: an
    # unrelaxed interstitial sits at 0.6 to 0.8, atoms on top of each other below 0.5
    MIN_DIST_BUILT = 0.5
    # novelty (see Atomic environments) below which a cell's least novel atom has to
    # be, or no crystal is left between its defects
    MAX_BULK_NOVELTY = 1
    N_SELECT = 285  # defects to keep: 85 set ones and about 13 of each of the 15 kinds
    N_VARIANTS = 2  # perturbed copies of each kept defect, next to the relaxed one
    RELAX_STEPS = 10  # MLIP relaxation steps per kept defect
    return (
        MAX_ATOMS,
        MAX_BULK_NOVELTY,
        MAX_FORCE,
        MIN_DIST_BUILT,
        MIN_DIST_RATIO,
        N_SELECT,
        N_VARIANTS,
        RELAX_STEPS,
    )


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Host crystals
    The library starts from 51 curated crystals: 19 metals, 20 semiconductors and 12
    insulators (band gap of 4 eV and up) across 20 structure types, with experimental
    lattice parameters and band gaps (those of YN and BaC<sub>2</sub> are calculated),
    all written out in `CRYSTALS` of `curation.py`.

    A point defect needs a cell that keeps it away from its own periodic images:
    `supercell` takes the smallest supercell whose opposite faces are 10 Å apart, or the
    thickest one that fits into the atom limit. A cell also serves a defect better the
    more evenly it keeps the images away in all directions. Its isotropy measures that:
    the distance between nearest images over the edge of a cube of the cell's volume, 1
    for a cubic cell, up to 1.12 for one shaped like the fcc primitive cell and lower
    for flat or elongated ones. Click a point to see its supercell.
    """)


@app.cell
def _(MAX_ATOMS):
    bulks = bulk_library()
    # one atom below the limit, which leaves room for an interstitial
    supercells = bulks.structure.map(
        lambda cell: supercell(cell, max_atoms=MAX_ATOMS - 1)
    )
    _checks = pd.DataFrame(map(geometry_checks, supercells), index=bulks.index)
    _checks["isotropy"] = [isotropy(cell.cell.array) for cell in supercells]
    _formulas = bulks.index.str.replace(r"(\d+)", r"<sub>\1</sub>", regex=True)
    explorer(
        _checks.assign(structure=supercells, crystal=_formulas, cls=bulks["class"]),
        "min_cell_height",
        "isotropy",
        color="cls",
        title="crystal",
        tooltip_keys=["n_atoms"],
        x_axis={"label": "Smallest distance between opposite cell faces (Å)"},
        y_axis={"label": "Isotropy"},
    )
    return bulks, supercells


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Candidate defects
    Point defects, each in the supercell above:

    - **vacancy**: each symmetry-distinct site emptied
    - **split vacancy**: a neighbor of the same element halfway into the emptied site,
      the saddle point of a vacancy's hop in close-packed metals and the stable cation
      vacancy of corundum-type oxides
    - **substitution**: each distinct site taken by one of the up to eight elements
      around its own in the periodic table
    - **antisite** (compounds): each distinct site taken by another of the crystal's
      elements, if it is one of those eight or their electronegativities differ by less
      than 1
    - **interstitial** and **self-interstitial**: H, Li, C, N, O and the crystal's own
      elements in its two largest symmetry-distinct voids (Voronoi vertices and face
      centers)
    - **split interstitial**: two atoms of the same element share a site, along the
      [001], [110] and [111] directions

    Complexes:

    - **divacancy** and **dopant-vacancy**: a vacancy next to a vacancy or a
      substituent, on the nearest site and on the nearest one of the same element
    - **Frenkel pair**: an atom moved from its site to the nearest void past its first
      neighbors
    - **Schottky defect** (compounds): one formula unit of vacancies, which keeps the
      cell stoichiometric
    - **vacancy cluster** (elemental crystals): four sites next to each other emptied

    Planar defects:

    - **stacking fault**: the crystal above a plane it slips or faults on shifted along
      the plane by five vectors, cut at the two widest layer spacings
    - **grain boundary**: in cubic crystals eight coincidence-site-lattice boundaries
      from sigma 3 to 11, in ten others the twins they grow or deform into. The grains
      are shifted along the boundary to where they fit best

    Line defects:

    - **dislocation** (cubic metals and tetrahedral semiconductors): screw, edge, mixed
      and partial dislocations as quadrupoles

    No cell has a free surface: stacking faults tilt the cell so each periodic image is
    shifted against the next, grain boundary cells hold two boundaries and dislocation
    cells two dislocations of opposite Burgers vector.

    Each atom carries its distance from the defect as built (`defect_dist`): from the
    nearest changed site, boundary plane or dislocation line. It stays the same when the
    atoms move later on.
    """)


@app.cell
def _(MAX_ATOMS):
    def build_defects(crystal: pd.Series) -> list[dict]:
        """Every candidate defect of one crystal (a row of the library) with its
        geometry checks and distinct atomic environments.
        """
        structure = crystal.structure
        records = point_defects(
            structure,
            max_atoms=MAX_ATOMS,
            can_charge=crystal.band_gap > MIN_CHARGE_GAP,
        )
        for miller in crystal.fault_planes:
            records += stacking_faults(structure, miller, max_atoms=MAX_ATOMS)
        boundaries = {
            f"({''.join(map(str, plane))}) twin": (plane, math.pi)
            for plane in TWIN_PLANES.get(crystal.name, ())
        }
        if np.allclose(structure.cell.cellpar(), cubic(structure.cell.lengths()[0])):
            boundaries = GRAIN_BOUNDARIES
        records += grain_boundaries(structure, boundaries, max_atoms=MAX_ATOMS)
        if crystal.name in ELASTIC_CONSTANTS:
            records += dislocation_quadrupoles(
                structure,
                ELASTIC_CONSTANTS[crystal.name],
                DISLOCATIONS[crystal.spacegroup],
                max_atoms=MAX_ATOMS,
            )
        for record in records:
            record |= {
                "charges": record.get("charges", {0: 0}),
                "n_sites": record.get("n_sites", 0),
                "host": crystal.name,
                "family": FAMILIES[record["kind"]],
                **geometry_checks(record["structure"]),
                "environments": unique_environments(record["structure"]),
            }
        return records

    return (build_defects,)


@app.cell
def _(build_defects, bulks):
    records = Parallel(n_jobs=-1)(
        delayed(build_defects)(crystal) for _, crystal in bulks.iterrows()
    )
    built = pd.DataFrame(itertools.chain.from_iterable(records))
    built["defect"] = defect_names(built)  # for titles and tooltips
    bulk_ratio = bulks.min_dist_ratio.clip(upper=1)
    built["dist_vs_bulk"] = built.min_dist_ratio / built.host.map(bulk_ratio)
    kind_counts = pd.crosstab(
        built.kind.rename("defect kind"),
        built.host.map(bulks["class"]).rename("host class"),
        margins=True,
        margins_name="all",
    )
    mo.vstack(
        [
            mo.md(f"**{len(built)}** candidate defects in {len(bulks)} crystals:"),
            mo.Html(
                kind_counts.reindex([*FAMILIES, "all"]).dropna().astype(int).to_html()
            ),
        ]
    )
    return built, bulk_ratio


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Atomic environments
    A defect is local: it changes the surroundings of the atoms within a few Å and
    leaves the rest of the crystal as it was. To tell which atoms those are, every atom
    gets a rotation-invariant descriptor of its neighbors within 5.5 Å (radial shells
    times spherical harmonics, weighted by electronegativity, period and group).
    Principal components of the z-scored descriptors span the space distances are
    measured in. The unit of distance is `env_unit`: the median distance of a bulk
    crystal's environment to the nearest other bulk environment, so a novelty of 1 is as
    far from every bulk crystal as two bulk crystals are from each other.
    """)


@app.cell
def _(built, bulks):
    bulk_envs = np.vstack(list(map(unique_environments, bulks.structure)))
    candidate_envs = np.vstack(built.environments)
    project, explained_variance = fit_projection(np.vstack([candidate_envs, bulk_envs]))
    bulk_points = project(bulk_envs)
    candidate_points = project(candidate_envs)
    # each bulk environment's second nearest is its nearest other one
    env_unit = np.median(KDTree(bulk_points).query(bulk_points, k=[2])[0])
    owners = np.repeat(np.arange(len(built)), built.environments.map(len))
    env_novelty = pd.Series(nearest_distance(candidate_points, bulk_points) / env_unit)
    # of each candidate's most and least novel atom
    novelty = env_novelty.groupby(owners).agg(["max", "min"])
    mo.md(
        f"**{len(bulk_envs)}** distinct environments in the bulk crystals, "
        f"**{len(candidate_envs)}** in the candidates. The {bulk_points.shape[1]} "
        f"principal components kept explain **{explained_variance.sum():.1%}** of "
        "the variance."
    )
    return bulk_points, candidate_points, env_unit, novelty, owners, project


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### Validity filters
    Two things make a candidate unusable whatever it would add to the set:

    - **Overlapping atoms**: its closest pair is below `MIN_DIST_BUILT` of the
      distance in the perfect crystal, as where an interstitial is squeezed into too
      small a void or the shift of a stacking fault lands atoms on top of each other.
      A few relaxation steps do not repair that.
    - **No crystal left between its defects**: its least novel atom is
      `MAX_BULK_NOVELTY` or more from every perfect crystal, as where the cores of two
      dislocations are too close for their crystal. Such a cell holds overlapping
      defects, not the one it is named after, and with every atom novel the selection
      below would pick it first.

    Stoichiometry is not a filter: a grain boundary that lost the atoms too close
    across it is off-stoichiometric like every vacancy and interstitial, and as
    valid. The atom limit, a difference from the perfect crystal and a right-handed
    cell, without which some codes get the sign of the stress wrong, hold by
    construction, which the cell asserts.
    """)


@app.cell
def _(
    MAX_ATOMS,
    MAX_BULK_NOVELTY,
    MIN_DIST_BUILT,
    built,
    candidate_points,
    novelty,
    owners,
):
    scored = built.assign(novelty=novelty["max"], bulk_novelty=novelty["min"])
    assert scored.n_atoms.max() <= MAX_ATOMS
    assert scored.novelty.min() > 0
    assert all(np.linalg.det(atoms.cell.array) > 0 for atoms in scored.structure)
    faults = pd.DataFrame(
        {
            "overlapping atoms": scored.dist_vs_bulk < MIN_DIST_BUILT,
            "no crystal left between its defects": scored.bulk_novelty
            >= MAX_BULK_NOVELTY,
        }
    )
    _dropped_for = faults.groupby(scored.family.rename("defect family")).sum().T
    kept = ~faults.any(axis=1).to_numpy()
    kept_points = candidate_points[kept[owners]]
    candidates = scored[kept].reset_index(drop=True)
    kept_owners = np.repeat(
        np.arange(len(candidates)), candidates.environments.map(len)
    )
    _axes = {  # column -> title, x-axis label
        "n_atoms": ("Cell size", "Atoms in the cell"),
        "dist_vs_bulk": (
            "Closest pair of atoms",
            "Distance / covalent radii sum, relative to bulk",
        ),
        "min_cell_height": (
            "Cell thickness",
            "Smallest distance between opposite cell faces (Å)",
        ),
        "novelty": (
            "Distance from bulk",
            "Novelty of the most novel atom (bulk-to-bulk units)",
        ),
    }
    _by_family = candidates.groupby("family")
    mo.vstack(
        [
            mo.md(
                f"**{len(candidates)} of {len(kept)}** candidates pass both validity "
                "filters. Candidates each one drops, and those that pass:"
            ),
            mo.Html(_dropped_for.rename_axis("dropped for").to_html()),
            mv.widget_grid(
                {
                    title: mv.histogram(
                        dict(list(_by_family[column])),
                        bins=30,
                        x_axis={"label": label},
                        y_axis={"label": "Candidates"},
                    )
                    for column, (title, label) in _axes.items()
                },
                n_cols=2,
            ),
        ]
    )
    return candidates, kept_owners, kept_points


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Selection
    Greedy farthest-point selection over environments: each step takes the defect
    holding the environment farthest from everything covered so far, then counts all of
    its environments as covered. Coverage starts from the bulk crystals, so a defect
    counts only for what it adds to them.

    Farthest-point selection alone would spend the budget on the most exotic candidates
    (foreign atoms in tight voids) and skip vacancies, which change their surroundings
    least and matter most. So the first picks are set:

    - one vacancy of each element in every compound, and in elemental crystals with a
      band gap. Missing anions hold electrons (the F centers of halides and oxides),
      missing cations holes
    - O on an N site in every nitride, where it is the most common impurity
    - a whole C<sub>2</sub> unit missing from every dicarbide

    The steps after that take turns over the defect kinds, and within a kind over the
    crystals with the fewest turns so far, so every kind and every crystal get about an
    equal share. Each turn picks from one crystal's defects of one kind. The distance of
    each pick from the coverage before it shows what a larger budget would still buy.
    """)


@app.cell
def _(
    N_SELECT,
    bulk_points,
    bulks,
    candidates,
    env_unit,
    kept_owners,
    kept_points,
):
    _rng = np.random.default_rng(seed=0)
    # the label without the number that tells sites of one element apart
    _changes = candidates.label.str.replace(r"\d+$", "", regex=True).rename("change")
    _is_compound = bulks.structure.map(lambda cell: len(set(cell.symbols)) > 1)
    _gets_vacancies = candidates.host.map(_is_compound | (bulks.band_gap > 0))
    _is_set = (
        ((candidates.kind == "vacancy") & _gets_vacancies)
        | (_changes == "O_N")
        | ((_changes == "v_C+v_C") & candidates.host.str.endswith("C2"))
    )
    # candidate indices of one crystal and change or kind, in the order of the turns
    groups = [
        group.index.to_numpy()
        for _, group in candidates[_is_set].groupby(["host", _changes])
    ]
    n_set = len(groups)
    assert n_set <= N_SELECT, f"{N_SELECT=} leaves out some of the {n_set} set picks"
    host_turns = Counter(candidates.host[group[0]] for group in groups)
    open_groups = {
        kind: {host: group.index.to_numpy() for host, group in of_kind.groupby("host")}
        for kind, of_kind in candidates[~_is_set].groupby("kind")
    }
    while any(open_groups.values()):
        for _hosts in filter(None, open_groups.values()):
            _host = min(_hosts, key=lambda name: (host_turns[name], _rng.random()))
            groups.append(_hosts.pop(_host))
            host_turns[_host] += 1
    picks, pick_radii = select_by_coverage(
        kept_points, kept_owners, N_SELECT, covered=bulk_points, groups=groups
    )
    selected = candidates.iloc[picks].reset_index(drop=True)
    selected["pick_radius"] = np.array(pick_radii) / env_unit
    mo.vstack(
        [
            mo.md(
                f"**{len(selected)} of {len(candidates)}** defects of "
                f"{selected.kind.nunique()} kinds in {selected.host.nunique()} of "
                f"{len(bulks)} crystals, **{n_set}** of them set. One of every kind in "
                "every crystal that "
                f"hosts it would take {len(groups)}. The pick adding least is "
                f"**{selected.pick_radius.min():.2f}** bulk-to-bulk distances from "
                f"the coverage before it, **{(selected.pick_radius < 1).sum()}** "
                "picks add less than 1. Click a pick to see the defect as built, "
                "atoms colored by their distance from it."
            ),
            explorer(
                selected.reset_index(names="pick"),
                "pick",
                "pick_radius",
                color="family",
                title="defect",
                tooltip_keys=["n_atoms", "novelty"],
                x_axis={"label": "Pick"},
                y_axis={"label": "Distance from coverage (bulk-to-bulk units)"},
                atom_color_config=colored_by("defect_dist"),
            ),
        ]
    )
    return (selected,)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Relaxation
    A defect as built has its atoms where the perfect crystal had them: the neighbors of
    a vacancy have not moved in, an interstitial is wedged between atoms that have not
    made room. `relax` takes up to `RELAX_STEPS` steps down the energy surface of a
    universal MLIP. That is enough to settle most point defects and too few to converge
    the rest, on purpose: a converged set would hold the minima of one MLIP, and
    dislocations this close together run into each other and annihilate.

    The default is [MatterSim](https://github.com/microsoft/mattersim) v1 5M, whose code
    and weights are MIT-licensed and which is on the [Matbench Discovery molecular
    dynamics benchmark](https://matbench-discovery.materialsproject.org/benchmarks/md).
    Its 1M checkpoint (`MatterSim-v1.0.0-1M.pth`) is about twice as fast. Any ASE
    calculator works here, e.g. `mace_mp` of mace-torch or fairchem's
    `FAIRChemCalculator` for UMA.

    The plot shows how far each relaxation reached: the largest distance an atom moved
    against the largest among the tenth of the atoms farthest from the defect. Where
    those move as far as any, the cell is too small for the strain around the defect to
    die out, as around the dislocations. Click a point to see the relaxed defect, atoms
    colored by how far they moved.
    """)


@app.cell
def _(RELAX_STEPS, selected):
    _device = "cuda" if torch.cuda.is_available() else "cpu"
    calculator = MatterSimCalculator(
        load_path="MatterSim-v1.0.0-5M.pth", device=_device
    )
    relaxations = [
        relax(structure, calculator, max_steps=RELAX_STEPS)
        for structure in selected.structure
    ]
    relaxed = selected.join(pd.DataFrame(relaxations))
    relaxed["far_moved"] = [
        atoms.arrays["moved"][
            atoms.arrays["defect_dist"] >= np.quantile(atoms.arrays["defect_dist"], 0.9)
        ].max()
        for atoms in relaxed.relaxed
    ]
    _forces = ["f_max_built", "f_max_relaxed", "relax_steps"]
    explorer(
        relaxed.assign(structure=relaxed.relaxed),
        "max_moved",
        "far_moved",
        color="family",
        title="defect",
        tooltip_keys=_forces,
        x_axis={"label": "Largest distance an atom moved (Å)"},
        y_axis={"label": "Largest in the farthest tenth of atoms (Å)"},
        atom_color_config=colored_by("moved"),
    )
    return calculator, relaxed


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### Identity checks after relaxation
    Three questions to every relaxed point defect and complex, each answered against
    the perfect supercell it was built in (planar and line defects have no such
    reference):

    - **Is it still the same defect?** Every atom is assigned to the nearest site of
      the perfect supercell (Wigner-Seitz analysis). Empty sites count as vacancies,
      atoms sharing a site as interstitials and sites held by another element as
      substitutions. A defect whose counts changed is not what its label says, like a
      Frenkel pair whose interstitial fell back into its vacancy, and is dropped. Split
      defects are exempt: their atoms start out between sites, often nearest to one of
      another element, so their counts can change as they relax into what their label
      says.
    - **Is it a duplicate?** Two defects of the same host and composition can relax
      into the same structure. Each is compared with those before it under every
      symmetry operation of the supercell: the largest distance between matched atoms
      is 0 for the same structure. Below 0.1 Å the later defect is dropped.
    - **Which symmetry does it have?** The point group of the defect cell holds the
      operations of the crystal that the defect keeps. A relaxation follows forces
      with the symmetry of the structure, so it can raise the point group, as atoms
      merge or a defect heals, but not lower it. Reconstructions that break the
      symmetry are out of its reach, which is what the perturbed copies below are for.
    """)


@app.cell
def _(relaxed, supercells):
    checked = relaxed[relaxed.family.isin(["point", "complex"])].copy()
    _pristine = checked.host.map(supercells)
    for _name, _column in (("_built", "structure"), ("", "relaxed")):
        checked[f"sites{_name}"] = [  # like "vacancies: 1, interstitials: 1"
            ", ".join(f"{site}: {count}" for site, count in counts.items() if count)
            or "none"
            for counts in map(site_occupancy, checked[_column], _pristine)
        ]
        checked[f"point_group{_name}"] = checked[_column].map(point_group)
    # an atom of a split defect as built can be nearest to a site of another element
    _is_split = checked.kind.str.startswith("split")
    _changed_sites = (checked.sites != checked.sites_built) & ~_is_split
    # distance of each defect from the nearest one before it that could be the same
    checked["twin_dist"] = np.inf
    _formulas = checked.relaxed.map(lambda atoms: atoms.get_chemical_formula())
    for _, _alike in checked[~_changed_sites].groupby(["host", _formulas]):
        for _first, _second in itertools.combinations(_alike.index, 2):
            _apart = matched_distance(
                *_alike.relaxed[[_first, _second]], _pristine[_first]
            )
            checked.loc[_second, "twin_dist"] = min(checked.twin_dist[_second], _apart)
    _dropped = _changed_sites | (checked.twin_dist < 0.1)
    survivors = relaxed.drop(index=checked.index[_dropped])
    _keys = ["defect", "sites_built", "sites"]
    _keys += ["point_group_built", "point_group", "twin_dist"]
    _changed = _dropped | (checked.point_group != checked.point_group_built)
    _changes = checked.loc[_changed, _keys].rename(columns=LABELS)
    mo.vstack(
        [
            mo.md(
                f"**{len(survivors)} of {len(relaxed)}** relaxed defects go on: "
                f"**{_dropped.sum()}** of the {len(checked)} point defects and "
                "complexes changed their sites or repeat another one, "
                f"**{(_changed & ~_dropped).sum()}** more changed their point "
                "group. The closest two of the same host and composition are "
                f"**{checked.twin_dist.min():.2f} Å** apart."
            ),
            mo.Html(_changes.to_html(index=False, escape=False)),
        ]
    )
    return (survivors,)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Smaller cells and perfect crystals
    The energy of a charged cell also holds the interaction of the charge with its
    periodic images. A model can only tell that from the defect if it sees the same
    defect in [several cell sizes](https://arxiv.org/abs/2609.24293). So the anion
    vacancies that can be charged (in elemental crystals the only vacancy) also come in
    up to two smaller cells of at least 15 atoms and 5 Å between images. The perfect
    crystals join in all these sizes, as bulk data and as the reference that charged
    cells are aligned to (see Export).
    """)


@app.cell
def _(MAX_ATOMS, RELAX_STEPS, bulks, calculator, supercells, survivors):
    _perfect = [{"host": host, "structure": cell} for host, cell in supercells.items()]
    _sized, _polarons = [], []
    for _host, _cell in bulks.structure[bulks.band_gap > MIN_CHARGE_GAP].items():
        _anion = max(set(_cell.symbols), key=element_data.electronegativity.get)
        _labels = survivors.label[survivors.host == _host]
        _perfect += [
            {"host": _host, "structure": cell}
            for cell in smaller_supercells(_cell, max_atoms=MAX_ATOMS - 1)
        ]
        _sized += [
            {"host": _host, **record}
            for label in _labels[_labels.str.fullmatch(rf"v_{_anion}\d*")]
            for record in smaller_vacancies(_cell, label, max_atoms=MAX_ATOMS - 1)
        ]
        _polarons += [
            {"host": _host, **record}
            for record in polarons(_cell, max_atoms=MAX_ATOMS - 1)
        ]
    for _record in _sized:
        _relaxation = relax(_record["structure"], calculator, max_steps=RELAX_STEPS)
        _record["structure"] = _relaxation["relaxed"]
    for _record in _perfect:
        _record |= {"kind": "perfect crystal", "charges": {0: 0}}
        _record["label"] = _record["structure"].get_chemical_formula()
        _record["n_sites"] = len(_record["structure"])
    companions = pd.DataFrame([*_polarons, *_sized, *_perfect])
    _full_sizes = companions.host.map(supercells).map(len)
    companions["small_cell"] = companions.n_sites < _full_sizes
    companions["defect"] = defect_names(companions)
    companions["family"] = companions.kind.map(FAMILIES)
    mo.md(
        f"**{len(_sized)}** vacancies in smaller cells, **{len(_perfect)}** perfect "
        f"supercells and **{len(_polarons)}** polarons join the {len(survivors)} "
        "defects."
    )
    return (companions,)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Perturbed and charged copies
    Each defect left is kept as relaxed and joined by `N_VARIANTS` copies with a
    random 2 % cell strain and Gaussian displacements of 1 to 4 % of the host's bond
    length per direction. By MLIP energies of the perfect crystals, that stores as much
    energy as thermal motion at 70 K (1 %) to 1100 K (4 %) in the median host, about a
    third of that temperature in the softest and twice in the stiffest. In copies of
    point defects and complexes each atom of the first shell around a changed site is
    first pulled in or pushed out by up to 10 % of its distance, independent of the
    others. Defects reconstruct: their neighbors rebond, pair up or pucker, often into a
    minimum that a relaxation from the symmetric geometry never reaches, and these
    copies break the symmetry in its way.

    In a crystal with a band gap above `MIN_CHARGE_GAP` a defect can also hold charge.
    `charge_states` lists the total charges worth trying from ionic charges and valence
    electrons: 0 to +2 for the oxygen vacancy of MgO, 0 and -1 for boron in silicon.
    None is past 3 or traps more than two carriers. Each nonzero one adds two
    structures: the relaxed neutral defect at that charge, which differs from its
    neutral twin in nothing but the electrons (where a fast optical transition ends),
    and one more perturbed copy. That one has displaced atoms but no strain: the
    pressure of a charged cell is [not uniquely
    defined](https://infoscience.epfl.ch/handle/20.500.14299/114713), and its perfect
    crystal has to be in the same cell. Short of its ionic charge a defect traps
    electrons or holes (`trapped`), each of which often sits on one neighbor and changes
    that bond. So in every perturbed copy up to as many of the nearest neighbors as
    there are trapped carriers are pushed out together by 10 to 30 %, or around an empty
    site pulled in, after [ShakeNBreak](https://shakenbreak.readthedocs.io).

    `polarons` traps a carrier with no defect at all: an extra electron on a transition
    metal, a hole on a transition metal or oxygen or shared by a pair of halides, each
    with the lattice moved the way that would hold it there. Whether it stays is for DFT
    to find out: semilocal functionals spread out charge that hybrid ones localize, and
    even hybrid ones disagree on some of these, such as [the hole in
    rutile](https://arxiv.org/abs/2410.21452). The MLIP knows nothing of charge and
    would relax a polaron back into the perfect crystal, so polarons skip the selection
    and the relaxation.
    """)


@app.cell
def _(N_VARIANTS, bulk_ratio, bulks, companions, survivors):
    _rng = np.random.default_rng(seed=1)
    _defects = survivors.assign(structure=survivors.relaxed, small_cell=False)
    keep = ["host", "family", "kind", "label", "defect", "n_sites", "small_cell"]
    variants = []
    for _row in pd.concat([_defects, companions]).to_dict("records"):
        _info = {key: _row[key] for key in keep}
        for _charge, _trapped in _row["charges"].items():
            _info |= {"charge": _charge, "trapped": _trapped}
            _still = {"displacement_std": 0.0, "strain_std": 0.0}
            variants.append({**_info, **_still, "structure": _row["structure"]})
            if _row["small_cell"]:
                continue
            for _ in range(N_VARIANTS if _charge == 0 else 1):
                _base = _row["structure"]
                if _row["family"] in ("point", "complex"):
                    _centers, _own = _row["centers"], _row["own_atoms"]
                    _factors = bond_factors(_base, _centers[0], _own, _trapped, _rng)
                    _base = distorted(_base, _centers, _own, _factors)
                _spread = _rng.uniform(0.01, 0.04) * bulks.bond[_row["host"]]
                _strain = 0.0 if _charge else 0.02
                _noise = {"displacement_std": _spread, "strain_std": _strain}
                _structure = perturbed(_base, _rng, **_noise)
                variants.append({**_info, **_noise, "structure": _structure})
    variants = pd.DataFrame(variants)
    # 1 for an odd number of electrons, which needs spin polarization
    variants["min_unpaired"] = [
        (atoms.numbers.sum() - charge) % 2
        for atoms, charge in zip(variants.structure, variants.charge, strict=True)
    ]
    variants = variants.join(pd.DataFrame(map(geometry_checks, variants.structure)))
    variants["dist_vs_bulk"] = variants.min_dist_ratio / variants.host.map(bulk_ratio)
    # DFT settings depend on it
    variants["host_band_gap"] = variants.host.map(bulks.band_gap)
    return (variants,)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Screening for DFT
    The same MLIP stands in for DFT to drop structures too far from equilibrium
    before any DFT is spent on them: those with a pair of atoms too close or a force
    past the force limit. It sees charged structures as neutral ones.
    """)


@app.cell
def _(MAX_FORCE, MIN_DIST_RATIO, calculator, variants):
    samples = variants.join(mlip_screen(variants.structure, calculator))
    passes = pd.DataFrame(
        {
            f"no pair below {MIN_DIST_RATIO} of its bulk distance": samples.dist_vs_bulk
            >= MIN_DIST_RATIO,
            f"MLIP forces up to {MAX_FORCE} eV/Å": samples.f_max <= MAX_FORCE,
        }
    )
    passes_all = passes.all(axis=1)
    dataset = samples[passes_all].reset_index(drop=True)
    by_kind = passes.assign(both=passes_all).groupby(samples.kind).sum()
    _traps = passes_all[(samples.trapped > 0) & (samples.displacement_std > 0)]
    by_kind.insert(0, "structures", samples.kind.value_counts())
    by_kind = by_kind.reindex(list(FAMILIES)).dropna().astype(int)
    by_kind.loc["all"] = by_kind.sum()
    mo.vstack(
        [
            mo.md(
                f"**{len(dataset)} of {len(samples)}** structures pass the screen, "
                f"{_traps.mean():.0%} of the copies with bonds distorted for trapped "
                "carriers. "
                "Structures of each defect kind within each limit:"
            ),
            mo.Html(by_kind.rename_axis("defect kind").to_html()),
        ]
    )
    return dataset, samples


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    Up to 1000 structures, drawn at random, by the two numbers they are dropped on:
    those above the force limit or left of the distance limit are gone from here on.
    Click a point to see the structure with its MLIP forces as arrows and atoms colored
    by the size of the force, which shows what is wrong with it.
    """)


@app.cell
def _(MAX_FORCE, MIN_DIST_RATIO, samples):
    explorer(
        samples,
        "dist_vs_bulk",
        "f_max",
        color="family",
        title="defect",
        tooltip_keys=["n_atoms", "charge", "displacement_std"],
        x_axis={
            "label": "Closest pair distance / covalent radii sum, relative to bulk"
        },
        y_axis={"label": "Largest MLIP force (eV/Å)", "scale_type": "log"},
        ref_lines=[
            {"type": "horizontal", "y": MAX_FORCE, "label": "force limit"},
            {"type": "vertical", "x": MIN_DIST_RATIO, "label": "distance limit"},
        ],
        atom_color_config=colored_by("force_mlip"),
    )


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## The dataset
    Which defect kinds are in which class of host, how evenly the structures use the
    host crystals, which elements they hold and which of those enter only as
    substituents or interstitials.
    """)


@app.cell
def _(bulks, dataset):
    kind_by_class = pd.crosstab(dataset.kind, dataset.host.map(bulks["class"]))
    kind_by_class = kind_by_class.reindex(list(FAMILIES), fill_value=0)
    host_counts = dataset.host.value_counts().reindex(bulks.index, fill_value=0)
    mv.widget_grid(
        {
            "Structures of each defect kind, by host class": mv.bar_plot(
                [
                    {"x": list(FAMILIES), "y": kind_by_class[cls], "label": cls}
                    for cls in kind_by_class
                ],
                mode="stacked",
                orientation="horizontal",
                x_axis={"label": "Structures"},
                css="height: 450px;",  # room for a label on each of the 17 bars
            ),
            "Structures in each host crystal": mv.rainclouds(
                dict(list(host_counts.groupby(bulks["class"]))),
                x_axis={"label": "Structures per host crystal"},
            ),
        },
        n_cols=2,
    )


@app.cell
def _(bulks, dataset):
    element_counts = mv.count_elements(dataset.structure, count_mode="occurrence")
    foreign_elements = Counter(
        itertools.chain.from_iterable(
            set(structure.symbols) - set(bulks.structure[host].symbols)
            for structure, host in zip(dataset.structure, dataset.host, strict=True)
        )
    )
    mv.widget_grid(
        {
            "Structures holding each element": mv.periodic_table(element_counts),
            "Structures holding each element as a foreign atom": mv.periodic_table(
                pd.Series(foreign_elements)
            ),
        },
        n_cols=2,
    )


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### How far from bulk is each atom?
    Novelty is an atom's distance from the nearest bulk environment in bulk-to-bulk
    units. It should be largest at the defect and fall to zero beyond the 5.5 Å the
    descriptor sees plus however far the relaxation reached.
    """)


@app.cell
def _(bulk_points, dataset, env_unit, project):
    analyzed = dataset.assign(structure=[atoms.copy() for atoms in dataset.structure])
    for _structure in analyzed.structure:
        _points = project(environment_descriptors(_structure))
        _structure.set_array(
            "novelty", nearest_distance(_points, bulk_points) / env_unit
        )
    analyzed["novel_share"] = [
        (structure.arrays["novelty"] > 0.5).mean() for structure in analyzed.structure
    ]
    # one row per defect and polaron: charged twins of a neutral defect share its atoms
    unperturbed = analyzed[
        (analyzed.displacement_std == 0)
        & ((analyzed.charge == 0) | (analyzed.family == "polaron"))
        & (analyzed.family != "perfect")
        & ~analyzed.small_cell
    ]
    unperturbed = unperturbed.assign(
        structure=unperturbed.structure.map(defect_centered)
    )
    for _structure in unperturbed.structure:
        del _structure.arrays["force_mlip"]  # which the viewer would draw as arrows
    per_atom = pd.DataFrame(
        {
            key: np.hstack(
                [structure.arrays[key] for structure in unperturbed.structure]
            )
            for key in ("defect_dist", "novelty")
        }
    )
    per_atom = per_atom.sample(n=min(len(per_atom), 50_000), random_state=0)
    mv.density_scatter(
        per_atom.defect_dist,
        per_atom.novelty,
        x_axis={"label": LABELS["defect_dist"]},
        y_axis={"label": "Novelty (bulk-to-bulk units)"},
        parity=None,  # no y = x line or error metrics
    )
    return analyzed, unperturbed


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### Defects up close
    The defect with the fewest atoms of each of six kinds, shifted so it sits in the
    middle of its cell. All are relaxed except the polaron. Atoms are colored by
    novelty, which singles out the defect and shows how far into the crystal it reaches.
    """)


@app.cell
def _(unperturbed):
    _kinds = [
        *("vacancy", "split interstitial", "dopant-vacancy"),
        *("polaron", "grain boundary", "dislocation"),
    ]
    _examples = unperturbed.sort_values("n_atoms").groupby("kind").first()
    # a kind with no structure left has no tile
    _examples = _examples.reindex(_kinds).dropna(subset=["defect"])
    _tiles = {
        example.defect: mv.structure(
            example.structure,
            atom_color_config=colored_by("novelty"),
            show_polyhedra="never",
        )
        for example in _examples.itertuples()
    }
    mv.widget_grid(_tiles, n_cols=2)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### Browse the structures
    Each point is a relaxed defect or a polaron, placed by how much of its cell it
    changes and how far from bulk its most novel atom is: the points far up or far right
    are the structures least like anything in a perfect crystal. A point defect changes
    a few shells, a boundary or a dislocation core most of its cell, which is where its
    DFT cost goes. Click a point to show the structure with atoms colored by novelty.
    """)


@app.cell
def _(unperturbed):
    _most_novel = [atoms.arrays["novelty"].max() for atoms in unperturbed.structure]
    explorer(
        unperturbed.assign(most_novel=_most_novel),
        "novel_share",
        "most_novel",
        color="family",
        title="defect",
        tooltip_keys=["n_atoms", "charge", "f_max"],
        x_axis={"label": "Share of atoms with novelty above 0.5"},
        y_axis={"label": "Novelty of the most novel atom (bulk-to-bulk units)"},
        atom_color_config=colored_by("novelty"),
    )


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Export
    One extended XYZ frame per structure in a gzip-compressed file, which ASE reads as
    it is. The metadata holds how each structure was made, its total `charge` in e, the
    lowest possible number of unpaired electrons (`min_unpaired`, 0 or 1), its host's
    band gap and `n_sites`, the number of atoms of the perfect supercell a point defect,
    complex or polaron sits in (0 for planar and line defects). `small_cell` marks the
    vacancies and perfect crystals in smaller cells. The per-atom arrays are each atom's
    distance from the defect as built and how far the relaxation moved it (both only
    where there was one), its novelty and its MLIP force.

    `dft_category` says in words what decides a structure's DFT settings: whether the
    host is a metal (denser k-point mesh, and hybrid functionals are often run only
    where there is a band gap) and whether the cell holds vacuum (none here). It goes by
    the gap of the perfect crystal, which a defect state can still close.

    What a DFT run still has to decide:

    - **Lattice parameters** are experimental. The strain between them and those of the
      functional goes into every energy, so for formation energies rescale the cells.
    - **Spin**: structures with `min_unpaired` of 1 need spin polarization, without
      which the unpaired carrier is split evenly over both spins. More unpaired
      electrons can be lower in energy, as in the triplet of the NV<sup>-</sup> center
      in diamond. Fe, Co, Ni and Fe<sub>2</sub>O<sub>3</sub> (antiferromagnetic) need
      initial moments.
    - **Energies of charged cells** hold the charge times the average electrostatic
      potential, which codes set by convention, so save the potential at each atomic
      core (in VASP's OUTCAR) of every charged cell and of its perfect crystal: the
      unperturbed one of the same `host` whose `n_atoms` is `n_sites`. Far from the
      defect the two differ by the potential of the periodic charge and a constant,
      which aligns them.
    - **Periodic images** of a charge and the uniform background lower the energy by 1
      eV for ±1 at 10 Å in LiF, four times that for ±2. Models with long-range
      electrostatics and the same background can learn this. For others and for
      formation energies [correct it](https://arxiv.org/abs/1402.1226) with the host's
      electronic dielectric constant, as its ions have not relaxed around the charge.
      The forces belong to the uncorrected energies.
    - **Stresses of charged cells** depend on the average potential too, forces don't.
      Leave the stresses out of the training.
    - **Which charge states are stable** depends on the Fermi level. The ones here are a
      guess from ionic charges to start from, and in some the carrier may leave the
      defect for a band. Check where it is before using the label. The limits also leave
      out states that hybrid functionals do find, such as [negative oxygen vacancies in
      HfO<sub>2</sub>](https://arxiv.org/abs/cond-mat/0605593).
    """)


@app.cell
def _(analyzed):
    electrons = np.where(
        analyzed.host_band_gap == 0, "contains a metal", "band gap throughout"
    )
    labeled = analyzed.assign(
        dft_category=[f"{words}, no vacuum" for words in electrons]
    )
    info = labeled.drop(columns=["structure", "defect"])  # HTML, for display
    write_extxyz("tmp/defects.extxyz.gz", labeled.structure, info)
    mo.vstack(
        [
            mo.md(
                f"**{len(labeled)}** structures written to `tmp/defects.extxyz.gz`, "
                "by DFT category, and the spread of each number in their metadata:"
            ),
            mo.Html(
                labeled.dft_category.rename("DFT category")
                .value_counts()
                .to_frame("structures")
                .to_html()
            ),
            info.describe().round(3),
        ]
    )


if __name__ == "__main__":
    app.run()
