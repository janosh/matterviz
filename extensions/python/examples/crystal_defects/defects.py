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
#   "mace-torch", # installs ase, matscipy and scipy, which are imported too
#   "marimo",
#   "matterviz>=0.11",
#   "moyopy",
#   "numpy",
#   "pandas",
#   "requests",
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
    from collections import Counter

    import marimo as mo
    import numpy as np
    import pandas as pd
    from curation import (
        bulk_library,
        cubic,
        environment_descriptors,
        explorer,
        fit_projection,
        geometry_checks,
        mlip_screen,
        nearest_distance,
        perturbed,
        relax,
        select_by_coverage,
        unique_environments,
        write_extxyz,
    )
    from defect_builders import (
        ATOMS_ADDED,
        DISLOCATIONS,
        ELASTIC_CONSTANTS,
        dislocation_quadrupoles,
        distorted,
        grain_boundaries,
        off_stoichiometry,
        point_defects,
        stacking_faults,
        supercell,
    )
    from joblib import Parallel, delayed
    from mace.calculators import mace_mp
    from scipy.spatial import KDTree

    import matterviz as mv
    from matterviz.formula import reduced_composition


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    # Generating and studying crystal defects
    Point defects, defect complexes, stacking faults, grain boundaries and dislocations
    in a library of bulk crystals: built, checked, picked for how unlike the perfect
    crystals their atomic environments are, relaxed a few steps with an MLIP, perturbed
    and screened. The second half looks at what came out: which defects each kind of
    crystal hosts, how far from bulk each atom is, how much of its cell a defect
    changes, and every structure in a viewer linked to a map of the set.

    As it stands the notebook makes a few hundred structures from 45 curated crystals in
    a few minutes on a laptop. `N_MP_CRYSTALS` and `N_SELECT` scale it to tens of
    thousands with crystals from the Materials Project. Every structure is a periodic
    cell without a free surface and small enough for DFT, so the export can go into a
    DFT workflow or the training set of an MLIP as it is.
    """)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Limits
    Every number a structure is held to, in one place. The atom limit keeps each cell
    affordable in DFT, the force limit drops structures too far from any minimum to be
    worth a calculation.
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
    N_SELECT = 210  # defects to keep: about 15 of each of the 14 kinds
    N_VARIANTS = 2  # perturbed copies of each kept defect, next to the relaxed one
    N_MP_CRYSTALS = 0  # Materials Project crystals on top of the 45 curated ones
    RELAX_STEPS = 10  # MLIP relaxation steps per kept defect
    FAMILIES = {  # defect kind -> family
        "vacancy": "point",
        "substitution": "point",
        "antisite": "point",
        "interstitial": "point",
        "self-interstitial": "point",
        "split interstitial": "point",
        "divacancy": "complex",
        "dopant-vacancy": "complex",
        "Frenkel pair": "complex",
        "Schottky defect": "complex",
        "vacancy cluster": "complex",
        "stacking fault": "planar",
        "grain boundary": "planar",
        "dislocation": "line",
    }
    return (
        FAMILIES,
        MAX_ATOMS,
        MAX_FORCE,
        MIN_DIST_BUILT,
        MIN_DIST_RATIO,
        N_MP_CRYSTALS,
        N_SELECT,
        N_VARIANTS,
        RELAX_STEPS,
    )


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Host crystals
    The library starts from 45 curated crystals: 17 metals, 16 semiconductors and 12
    insulators (band gap of 4 eV and up) across 16 structure types, with experimental
    band gaps. `N_MP_CRYSTALS` adds stable, experimentally observed crystals from the
    Materials Project (needs an API key), each picked as the one whose atomic
    environments are least like those already in the library, in turns over metals,
    semiconductors and insulators by PBE band gap.

    A point defect needs a cell that keeps it away from its own periodic images:
    `supercell` takes the smallest supercell whose opposite faces are 10 Å apart, or the
    thickest one that fits into the atom limit.
    """)


@app.cell
def _(MAX_ATOMS, N_MP_CRYSTALS):
    bulks = bulk_library(N_MP_CRYSTALS)
    # one atom below the limit, which leaves room for an interstitial
    supercells = bulks.structure.map(
        lambda cell: supercell(cell, max_atoms=MAX_ATOMS - 1)
    )
    supercell_checks = pd.DataFrame(map(geometry_checks, supercells), index=bulks.index)
    mv.scatter_plot(
        [
            {
                "x": group.n_atoms,
                "y": group.min_cell_height.round(2),
                "label": cls,
                "metadata": [{"crystal": name} for name in group.index],
                "markers": "points",
            }
            for cls, group in supercell_checks.groupby(bulks["class"])
        ],
        x_axis={"label": "Atoms in the supercell"},
        y_axis={"label": "Smallest distance between opposite cell faces (Å)"},
        css="height: 350px;",
    )
    return bulks, supercells


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Candidate defects
    Point defects, each in the supercell above:

    - **vacancy**: each symmetry-distinct site emptied
    - **substitution**: each distinct site taken by a neighbor of its element in the
      periodic table (same group one period up or down, same period one group left or
      right)
    - **antisite** (compounds): each distinct site taken by another of the crystal's
      elements, if their electronegativities differ by less than 1
    - **interstitial** and **self-interstitial**: H, Li, C, N, O and the crystal's own
      elements in its two largest symmetry-distinct voids (Voronoi vertices and face
      centers)
    - **split interstitial** (elemental crystals): two atoms share a site, along the
      [001], [110] and [111] directions

    Complexes:

    - **divacancy** and **dopant-vacancy**: a vacancy next to a vacancy or a substituent
    - **Frenkel pair**: an atom moved from its site to the nearest void past its first
      neighbors
    - **Schottky defect** (compounds): one formula unit of vacancies, which keeps the
      cell stoichiometric
    - **vacancy cluster** (elemental crystals): four sites next to each other emptied

    Planar defects:

    - **stacking fault**: the crystal above one of its low-energy planes shifted along
      it by five vectors, cut at the two widest layer spacings
    - **grain boundary** (cubic crystals): eight coincidence-site-lattice boundaries
      from sigma 3 to 11, twins, twists and symmetric tilts

    Line defects:

    - **dislocation** (cubic metals and tetrahedral semiconductors): screw, edge, mixed
      and partial dislocations as quadrupoles

    No cell has a free surface: stacking faults tilt the cell so each periodic image is
    shifted against the next, grain boundary cells hold two boundaries and dislocation
    cells two dislocations of opposite Burgers vector.

    Each atom carries its distance from the defect (`defect_dist`): from the nearest
    changed site, boundary plane or dislocation line.
    """)


@app.cell
def _(FAMILIES, MAX_ATOMS):
    def build_defects(crystal: pd.Series, n_pristine: int) -> list[dict]:
        """Every candidate defect of one crystal (a row of the library) with its
        geometry checks, distinct atomic environments and atom bookkeeping against the
        ``n_pristine`` atoms of the crystal's supercell.
        """
        structure = crystal.structure
        records = point_defects(structure, max_atoms=MAX_ATOMS)
        for miller in crystal.surfaces:
            records += stacking_faults(structure, miller, max_atoms=MAX_ATOMS)
        if np.allclose(structure.cell.cellpar(), cubic(structure.cell.lengths()[0])):
            records += grain_boundaries(structure, max_atoms=MAX_ATOMS)
        if crystal.name in ELASTIC_CONSTANTS:
            records += dislocation_quadrupoles(
                structure,
                ELASTIC_CONSTANTS[crystal.name],
                DISLOCATIONS[crystal.spacegroup],
                max_atoms=MAX_ATOMS,
            )
        formula_unit = reduced_composition(Counter(structure.symbols))
        for record in records:
            defective = record["structure"]
            record |= {
                "host": crystal.name,
                "family": FAMILIES[record["kind"]],
                **geometry_checks(defective),
                "off_stoichiometry": off_stoichiometry(defective, formula_unit),
                "atoms_added": len(defective) - n_pristine,
                "environments": unique_environments(defective),
            }
        return records

    return (build_defects,)


@app.cell
def _(FAMILIES, build_defects, bulks, supercells):
    records = Parallel(n_jobs=-1)(
        delayed(build_defects)(crystal, len(supercells[name]))
        for name, crystal in bulks.iterrows()
    )
    built = pd.DataFrame(itertools.chain.from_iterable(records))
    bulk_ratio = bulks.min_dist_ratio.clip(upper=1)
    built["dist_vs_bulk"] = built.min_dist_ratio / built.host.map(bulk_ratio)
    print(f"{len(built)} candidate defects in {len(bulks)} crystals")
    kind_counts = pd.crosstab(built.kind, built.host.map(bulks["class"]))
    kind_counts.loc[list(FAMILIES)]
    return built, bulk_ratio


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### Atom bookkeeping
    Independent of how each builder edits a cell, the atom count has to change by what
    the defect's kind says, and defects that only move atoms have to stay
    stoichiometric. Grain boundaries are exempt: atoms that end up too close across the
    boundary are removed, and the boundaries left off-stoichiometric are dropped below.
    """)


@app.cell
def _(built, bulks):
    points = built[built.kind.isin(ATOMS_ADDED)]
    assert (points.atoms_added == points.kind.map(ATOMS_ADDED)).all()
    schottky = built[built.kind == "Schottky defect"]
    formula_unit_sizes = bulks.structure.map(
        lambda cell: sum(reduced_composition(Counter(cell.symbols)).values())
    )
    assert (schottky.atoms_added == -schottky.host.map(formula_unit_sizes)).all()
    keeps_formula = built.kind.isin(
        ["Frenkel pair", "Schottky defect", "stacking fault", "dislocation"]
    )
    assert (built.off_stoichiometry[keeps_formula] == 0).all()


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
    novelty = env_novelty.groupby(owners).max().to_numpy()
    print(
        f"{len(bulk_envs)} bulk environments, {len(candidate_envs)} in the candidates"
    )
    print("variance explained by 16 components:", explained_variance.sum().round(3))
    return bulk_points, candidate_points, env_unit, novelty, owners, project


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### Checks on the candidates
    A candidate is dropped if it is too large, if two of its atoms overlap, if it is a
    grain boundary or line defect that lost its stoichiometry, or if none of its atoms
    sees anything a perfect crystal does not have: a stacking fault shifted by a lattice
    vector is the perfect crystal again.
    """)


@app.cell
def _(MAX_ATOMS, MIN_DIST_BUILT, built, candidate_points, novelty, owners):
    scored = built.assign(novelty=novelty)
    is_extended = scored.family.isin(["planar", "line"])
    valid = pd.DataFrame(
        {
            f"at most {MAX_ATOMS} atoms": scored.n_atoms <= MAX_ATOMS,
            "no overlapping atoms": scored.dist_vs_bulk >= MIN_DIST_BUILT,
            "stoichiometric boundaries and lines": ~is_extended
            | (scored.off_stoichiometry == 0),
            "differs from the perfect crystal": scored.novelty > 0.01,
        }
    )
    print(valid.groupby(scored.family).mean().round(2).T.to_string())
    kept = valid.all(axis=1).to_numpy()
    kept_points = candidate_points[kept[owners]]
    candidates = scored[kept].reset_index(drop=True)
    kept_owners = np.repeat(
        np.arange(len(candidates)), candidates.environments.map(len)
    )
    print(f"{len(candidates)} of {len(kept)} candidates pass")

    _titles = {
        "n_atoms": "Atoms",
        "dist_vs_bulk": "Closest pair / covalent radii sum, relative to bulk",
        "min_cell_height": "Smallest distance between opposite cell faces (Å)",
        "novelty": "Most novel atom (bulk-to-bulk units)",
    }
    _by_family = candidates.groupby("family")
    mv.widget_grid(
        {
            title: mv.histogram(dict(list(_by_family[column])), bins=30)
            for column, title in _titles.items()
        },
        n_cols=2,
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
    least and matter most. The steps therefore take turns over the defect kinds, and
    within a kind over the crystals with the fewest turns so far, so every kind and
    every crystal get an equal share. Each turn picks from one crystal's defects of one
    kind. About 480 turns give every crystal one defect of each kind it can host. The
    distance of each pick from the coverage before it shows what a larger budget would
    still buy.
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
    open_groups = {
        kind: {host: group.index.to_numpy() for host, group in of_kind.groupby("host")}
        for kind, of_kind in candidates.groupby("kind")
    }
    host_turns: Counter[str] = Counter()
    groups = []  # candidate indices of one crystal and kind, in the order of the turns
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
    print(
        f"{len(selected)} of {len(candidates)} defects of {selected.kind.nunique()} "
        f"kinds in {selected.host.nunique()} of {len(bulks)} crystals"
    )
    mv.scatter_plot(
        selected.reset_index(names="pick"),
        x="pick",
        y="pick_radius",
        color="family",
        x_axis={"label": "Pick"},
        y_axis={"label": "Distance from coverage (bulk-to-bulk units)"},
        css="height: 350px;",
    )
    return (selected,)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Relaxation
    A defect as built has its atoms where the perfect crystal had them: the neighbors of
    a vacancy have not moved in, an interstitial is wedged between atoms that have not
    made room. `relax` takes up to `RELAX_STEPS` steps down the energy surface of a
    universal MLIP, which moves crowded atoms apart without converging to a minimum only
    that MLIP has. Any ASE calculator works here, e.g. fairchem's `FAIRChemCalculator`
    for UMA.
    """)


@app.cell
def _(MAX_FORCE, RELAX_STEPS, selected):
    calculator = mace_mp(model="small", default_dtype="float32")
    relaxations = [
        relax(structure, calculator, max_steps=RELAX_STEPS)
        for structure in selected.structure
    ]
    relaxed = selected.join(pd.DataFrame(relaxations))
    mv.scatter_plot(
        [
            {
                "x": group.f_max_built,
                "y": group.f_max_relaxed,
                "label": family,
                "metadata": group[["host", "label", "relax_steps", "max_moved"]].round(
                    2
                ),
                "markers": "points",
            }
            for family, group in relaxed.groupby("family")
        ],
        x_axis={"label": "Largest MLIP force as built (eV/Å)", "scale_type": "log"},
        y_axis={
            "label": f"After up to {RELAX_STEPS} steps (eV/Å)",
            "scale_type": "log",
        },
        ref_lines=[{"type": "horizontal", "y": MAX_FORCE, "label": "force limit"}],
        css="height: 400px;",
    )
    return calculator, relaxed


@app.cell
def _(relaxed):
    # the defect whose atoms moved farthest: arrows from built to relaxed positions
    farthest = relaxed.loc[relaxed.max_moved.idxmax()]
    print(f"{farthest.host} {farthest.label}: moved up to {farthest.max_moved:.2f} Å")
    mv.structure_diff(farthest.structure, farthest.relaxed)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Perturbed copies
    Each selected defect is kept as relaxed and joined by `N_VARIANTS` copies with a
    random 1 % cell strain and Gaussian displacements of 0.01 to 0.05 Å. In copies of
    point defects and complexes the first shell of atoms around each changed site is
    first pulled in or pushed out by up to 10 % of its distance, about as far as the
    force limit allows. Defects reconstruct: their neighbors rebond, pair up or pucker,
    often into a minimum that a relaxation from the undistorted geometry never reaches,
    and these copies sample toward it.
    """)


@app.cell
def _(N_VARIANTS, bulk_ratio, bulks, relaxed):
    _rng = np.random.default_rng(seed=1)
    keep = ["host", "family", "kind", "label", "f_max_built", "relax_steps"]
    variants = []
    for _row in relaxed.to_dict("records"):
        _info = {key: _row[key] for key in keep}
        _unperturbed = {"shell_factor": 1.0, "displacement_std": 0.0, "strain_std": 0.0}
        variants.append({**_info, **_unperturbed, "structure": _row["relaxed"]})
        for _ in range(N_VARIANTS):
            _base, _shell_factor = _row["relaxed"], 1.0
            if _row["family"] in ("point", "complex"):
                _shell_factor = _rng.uniform(0.9, 1.1)
                _base = distorted(
                    _base, _row["centers"], _row["own_atoms"], _shell_factor
                )
            _noise = {"displacement_std": _rng.uniform(0.01, 0.05), "strain_std": 0.01}
            _structure = perturbed(_base, _rng, **_noise)
            variants.append(
                {
                    **_info,
                    "shell_factor": _shell_factor,
                    **_noise,
                    "structure": _structure,
                }
            )
    variants = pd.DataFrame(variants)
    variants = variants.join(pd.DataFrame(map(geometry_checks, variants.structure)))
    variants["dist_vs_bulk"] = variants.min_dist_ratio / variants.host.map(bulk_ratio)
    # DFT settings depend on it
    variants["host_band_gap"] = variants.host.map(bulks.band_gap)
    return (variants,)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Final checks
    The same MLIP stands in for DFT forces to drop structures past the force limit
    before any DFT is spent on them.
    """)


@app.cell
def _(MAX_ATOMS, MAX_FORCE, MIN_DIST_RATIO, calculator, variants):
    samples = variants.join(mlip_screen(variants.structure, calculator))
    passes = pd.DataFrame(
        {
            f"at most {MAX_ATOMS} atoms": samples.n_atoms <= MAX_ATOMS,
            f"no pair below {MIN_DIST_RATIO} of its bulk distance": samples.dist_vs_bulk
            >= MIN_DIST_RATIO,
            f"MLIP forces up to {MAX_FORCE} eV/Å": samples.f_max <= MAX_FORCE,
        }
    )
    passes_all = passes.all(axis=1)
    dataset = samples[passes_all].reset_index(drop=True)
    print(passes.sum().rename("structures passing").to_string())
    print(f"{len(dataset)} of {len(samples)} structures pass every check")
    share_passing = passes_all.groupby(samples.kind).mean().round(2)
    print(share_passing.rename("share passing").to_string())
    return (dataset,)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## The dataset
    Which defect kinds are in which class of host, how evenly the structures use the
    host crystals, which elements they hold and which of those enter only as
    substituents or interstitials.
    """)


@app.cell
def _(FAMILIES, bulks, dataset):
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
            ),
            "Structures in each host crystal": mv.rainclouds(
                dict(list(host_counts.groupby(bulks["class"])))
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


@app.cell
def _(dataset):
    # distributions per defect family
    _by_family = dataset.groupby("family")
    mv.widget_grid(
        {
            "Atoms": mv.histogram(dict(list(_by_family.n_atoms)), bins=20),
            "Largest MLIP force (eV/Å)": mv.rainclouds(dict(list(_by_family.f_max))),
            "Closest pair / covalent radii sum, relative to bulk": mv.histogram(
                dict(list(_by_family.dist_vs_bulk)), bins=20
            ),
        },
        n_cols=3,
    )


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### How far from bulk is each atom?
    Novelty is an atom's distance from the nearest bulk environment in bulk-to-bulk
    units. It should be largest at the defect and fall to zero beyond the 5.5 Å the
    descriptor sees plus however far the relaxation reached. The share of a structure's
    atoms that are away from bulk tells how much of its DFT cost goes into the defect: a
    point defect changes a few shells, a boundary or a dislocation core most of its
    cell.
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
    unperturbed = analyzed[analyzed.displacement_std == 0]
    per_atom = pd.DataFrame(
        {
            key: np.hstack(
                [structure.arrays[key] for structure in unperturbed.structure]
            )
            for key in ("defect_dist", "novelty")
        }
    )
    per_atom = per_atom.sample(n=min(len(per_atom), 50_000), random_state=0)
    mv.widget_grid(
        {
            "Novelty of each atom by its distance from the defect": mv.density_scatter(
                per_atom.defect_dist,
                per_atom.novelty,
                x_axis={"label": "Distance from the defect (Å)"},
                y_axis={"label": "Novelty (bulk-to-bulk units)"},
                parity=None,  # no y = x line or error metrics
            ),
            "Share of atoms with novelty above 0.5": mv.rainclouds(
                dict(list(unperturbed.groupby("family").novel_share))
            ),
        },
        n_cols=2,
    )
    return analyzed, unperturbed


@app.cell
def _(unperturbed):
    # one relaxed defect of each family, atoms colored by novelty
    examples = unperturbed.groupby("family").first()
    mv.widget_grid(
        {
            f"{family}: {example.label} in {example.host}": mv.structure(
                example.structure,
                atom_color_config={"mode": "property", "property_key": "novelty"},
            )
            for family, example in examples.iterrows()
        },
        n_cols=2,
    )


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ### Browse the structures
    Each point is a structure, placed by the mean of its atoms' environments (first two
    principal components) and colored by defect family. Click a point to show the
    structure with its MLIP forces as arrows. Clicking elements in the periodic table
    dims the structures without them.
    """)


@app.cell
def _(analyzed, project):
    keys = ["host", "kind", "label", "n_atoms", "shell_factor", "f_max", "novel_share"]
    explorer(analyzed, project, color="family", tooltip_keys=keys)


@app.cell(hide_code=True)
def _():
    mo.md(r"""
    ## Export
    One extended XYZ frame per structure. The metadata holds how each structure was made
    and its host's band gap, the per-atom arrays each atom's distance from the defect,
    its novelty and its MLIP force.

    `dft_category` says in words what decides a structure's DFT settings: whether the
    host is a metal (denser k-point mesh, and hybrid functionals are often run only
    where there is a band gap) and whether the cell holds vacuum (none here). It goes by
    the gap of the perfect crystal, which a defect state can still close.

    Not covered: charge states. Every structure here is neutral, while a
    point defect in a semiconductor or insulator is stable in several charge states with
    different geometries, which [doped](https://github.com/SMTG-Bham/doped) enumerates
    from oxidation states.
    """)


@app.cell
def _(analyzed):
    electrons = np.where(
        analyzed.host_band_gap == 0, "contains a metal", "band gap throughout"
    )
    labeled = analyzed.assign(
        dft_category=[f"{words}, no vacuum" for words in electrons]
    )
    print(labeled.dft_category.value_counts().to_string())
    info = labeled.drop(columns=["structure"])
    write_extxyz("defects.extxyz", labeled.structure, info)
    info.describe().round(3)


if __name__ == "__main__":
    app.run()
