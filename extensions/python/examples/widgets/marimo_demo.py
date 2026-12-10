"""marimo demo for matterviz widgets.

Run with `marimo edit examples/widgets/marimo_demo.py --no-sandbox --watch`.
"""

# marimo generates cells as `def _(...):` with injected args and `_`-prefixed cell-local
# names, which these rules can't tell apart from real code:
# ruff: file-ignore[missing-type-function-argument, missing-return-type-private-function]
# ruff: file-ignore[invalid-argument-name, used-dummy-variable]
# marimo scrolls outputs taller than ~580px (a 610px cap minus padding), so widget
# heights here stay below that.
# /// script
# dependencies = [
#     "ase>=3.30.0",
#     "marimo",
#     "monty>=2026.10.21",
#     "phonopy>=4.13.0",
#     "pymatgen>=2026.10.24",
# ]
# ///

import marimo


__generated_with = "0.20.2"
app = marimo.App(width="full")


@app.cell
def _():
    import gzip
    import itertools
    import json
    import os
    from typing import Final

    import marimo as mo
    import numpy as np
    from ase.build import bulk, molecule
    from phonopy.structure.atoms import PhonopyAtoms
    from pymatgen.core import Composition, Lattice, Structure

    import matterviz as mv

    np_rng = np.random.default_rng(seed=0)
    return (
        Composition,
        Final,
        Lattice,
        PhonopyAtoms,
        Structure,
        bulk,
        gzip,
        itertools,
        json,
        mo,
        molecule,
        np,
        np_rng,
        os,
        mv,
    )


@app.cell
def _(mo):
    mo.md("""
    ### Convex Hull Widget
    Build a compact Li-Fe-O phase diagram and visualize its convex hull.
    """)


@app.cell
def _(Composition, itertools, np_rng, mv):
    from pymatgen.analysis.phase_diagram import PDEntry, PhaseDiagram

    _stable_phases = {
        "Li": -1.9,
        "Fe": -4.2,
        "O": -3.0,
        "Li2O": -15.8,
        "FeO": -13.0,
        "Fe2O3": -33.0,
        "Fe3O4": -46.0,
        "LiFeO2": -25.0,
        "Li5FeO4": -58.0,
        "LiFe5O8": -92.0,
        "Li2Fe2O4": -52.0,
        "LiFeO3": -31.0,
        "Li2FeO3": -37.0,
        "LiFe2O4": -46.0,
        "Li3FeO3": -42.0,
        "Fe2O5": -40.0,
    }
    _entries = [PDEntry(Composition(c), e) for c, e in _stable_phases.items()]
    _hull = PhaseDiagram(_entries)

    _seen = set(_stable_phases)
    for _li, _fe, _o in itertools.product(range(7), range(7), range(1, 8)):
        if _li == 0 and _fe == 0:
            continue
        _comp = Composition({"Li": _li, "Fe": _fe, "O": _o})
        if _comp.reduced_formula in _seen:
            continue
        _seen.add(_comp.reduced_formula)
        _delta = min(np_rng.lognormal(mean=-3.2, sigma=1.0), 0.25)
        _entries.append(
            PDEntry(_comp, _hull.get_hull_energy(_comp) + _delta * _comp.num_atoms)
        )
    _phase_diag = PhaseDiagram(_entries)

    mv.convex_hull(entries=_phase_diag, style="height: 500px;")


@app.cell
def _(mo):
    mo.md("""
    ### Structure Widget
    Render a wurtzite GaN crystal with bonds in an interactive 3D view.
    """)


@app.cell
def _(Lattice, Structure, mv):
    gan_struct = Structure(
        lattice=Lattice.hexagonal(3.19, 5.19),
        species=["Ga", "Ga", "N", "N"],
        coords=[
            [1 / 3, 2 / 3, 0],
            [2 / 3, 1 / 3, 0.5],
            [1 / 3, 2 / 3, 0.375],
            [2 / 3, 1 / 3, 0.875],
        ],
    )
    mv.structure(structure=gan_struct, style="height: 400px;")
    return (gan_struct,)


@app.cell
def _(mo):
    mo.md("""
    ### Multi-Vector Comparison
    Compare per-atom forces from two methods (e.g. DFT vs MLFF) on the same structure.
    Each vector set gets a distinct color and can be toggled independently.
    """)


@app.cell
def _(gan_struct, mv):
    _struct_multi_vec = gan_struct.copy(
        site_properties={
            "force_DFT": [
                [0.15, -0.08, 0.03],
                [-0.12, 0.18, -0.06],
                [0.03, 0.06, -0.22],
                [-0.09, -0.03, 0.15],
            ],
            "force_MLFF": [
                [0.13, -0.07, 0.04],
                [-0.11, 0.16, -0.05],
                [0.02, 0.07, -0.20],
                [-0.08, -0.04, 0.14],
            ],
        }
    )
    mv.structure(
        structure=_struct_multi_vec,
        vector_configs={
            "force_DFT": {"color": "#e74c3c"},
            "force_MLFF": {"color": "#3498db"},
        },
        vector_origin_gap=0.3,
        style="height: 400px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### Brillouin Zone Widget
    Show the reciprocal-space Brillouin zone for the structure above.
    """)


@app.cell
def _(gan_struct, mv):
    mv.brillouin_zone(structure=gan_struct, show_vectors=True, style="height: 400px;")


@app.cell
def _(mo, mv):
    mo.md(f"""
    ### XRD Widget
    Compute and display an XRD pattern for rutile {mv.formula_html("TiO2")}.
    """)


@app.cell
def _(Lattice, Structure, mv):
    _tio2_struct = Structure(
        Lattice.tetragonal(4.594, 2.959),
        ["Ti", "Ti", "O", "O", "O", "O"],
        [
            [0, 0, 0],
            [0.5, 0.5, 0.5],
            [0.305, 0.305, 0],
            [0.695, 0.695, 0],
            [0.195, 0.805, 0.5],
            [0.805, 0.195, 0.5],
        ],
    )
    mv.xrd_plot(_tio2_struct, style="height: 350px;")


@app.cell
def _(mo, mv):
    _formulas = ("TiO2", "Li1-xCoO2", "CuSO4·5H2O", "[Fe(CN)6]^4-", "La2NiO4 + NiO")
    mo.md(
        "### Formula Markup\n`mv.formula_html` renders formulas with HTML subscripts "
        "and superscripts, the way the widgets label them.\n\n"
        "| Input | Rendered |\n| --- | --- |\n"
        + "\n".join(
            f"| `{_formula}` | {mv.formula_html(_formula)} |" for _formula in _formulas
        )
    )


@app.cell
def _(mo):
    mo.md("""
    ### Trajectory Widget
    Generate a short perturbed Fe trajectory and plot structure with
    scalar metadata.
    """)


@app.cell
def _(Lattice, Structure, np, np_rng, mv):
    _trajectory = []
    _base_struct = Structure(
        lattice=Lattice.cubic(3.0),
        species=("Fe", "Fe"),
        coords=((0, 0, 0), (0.5, 0.5, 0.5)),
    )
    for _idx in range(_n_steps := 20):
        _frame = _base_struct.perturb(distance=0.2).copy()
        _energy = _n_steps / 2 - _idx * np_rng.random()
        np.fill_diagonal(_dist := _frame.distance_matrix, np.inf)
        _trajectory.append(
            {"structure": _frame, "energy": _energy, "force_max": 1 / _dist.min()}
        )

    mv.trajectory(
        trajectory=_trajectory,
        display_mode="structure+plot",
        style="height: 560px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### Scatter Plot Widget
    Dual-axis comparison of `sin(x)` and `cos(x)` with shared x-values.
    """)


@app.cell
def _(np, mv):
    x_vals = np.linspace(0, 6.0, 60)
    scatter_series = [
        dict(label="sin(x)", x=x_vals, y=np.sin(x_vals)),
        dict(label="cos(x)", x=x_vals, y=np.cos(x_vals), y_axis="y2"),
    ]
    mv.scatter_plot(
        series=scatter_series,
        x_axis={"label": "x"},
        y_axis={"label": "sin(x)"},
        y2_axis={"label": "cos(x)", "color": "#ff7f0e"},
        display={"x_grid": True, "y_grid": True},
        legend={"position": "top-right"},
        style="height: 420px;",
    )
    return (scatter_series,)


@app.cell
def _(mo):
    mo.md("""
    ### Bar Plot Widget
    Grouped bars compare two model scores across the same sample indices.
    """)


@app.cell
def _(mv):
    bar_series = [
        {"label": "Model A", "x": [0, 1, 2], "y": [4.2, 5.1, 4.8]},
        {"label": "Model B", "x": [0, 1, 2], "y": [3.9, 4.6, 5.2]},
    ]
    mv.bar_plot(
        series=bar_series,
        mode="grouped",
        x_axis={"label": "Sample index"},
        y_axis={"label": "Score"},
        display={"y_grid": True},
        style="height: 360px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### Histogram Widget
    Overlaid histograms show the distributions of the two trigonometric series.
    """)


@app.cell
def _(mv, scatter_series):
    histogram_values = {series["label"]: series["y"] for series in scatter_series}
    mv.histogram(
        histogram_values,
        bins=20,
        x_axis={"label": "Value"},
        y_axis={"label": "Count"},
        style="height: 360px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### Band Structure Widget
    Load realistic phonon band structure data from test fixtures.
    """)


@app.cell
def _(json, mv):
    from monty.io import zopen
    from monty.json import MontyDecoder

    from matterviz.data import TEST_FILES

    _phonon_fixture_path = f"{TEST_FILES}/phonons/mp-2758-Sr4Se4-pbe.json.xz"
    with zopen(_phonon_fixture_path, mode="rt") as file:
        phonon_doc = json.loads(file.read(), cls=MontyDecoder)

    phonon_bands = phonon_doc.phonon_bandstructure
    mv.band_structure(band_structs=phonon_bands, style="height: 400px;")
    return (phonon_bands, phonon_doc)


@app.cell
def _(mo):
    mo.md("""
    ### DOS Widget
    Use matching phonon DOS data from the same fixture.
    """)


@app.cell
def _(phonon_doc, mv):
    phonon_dos = phonon_doc.phonon_dos
    mv.dos(doses=phonon_dos, style="height: 400px;")
    return (phonon_dos,)


@app.cell
def _(mo):
    mo.md("""
    ### Bands + DOS Widget
    Combine bands and DOS into a coordinated electronic-structure view.
    """)


@app.cell
def _(phonon_bands, phonon_dos, mv):
    mv.bands_and_dos(
        band_structs=phonon_bands, doses=phonon_dos, style="height: 500px;"
    )


@app.cell
def _(mo):
    mo.md("""
    ### Composition Widgets Grid
    Compare several compositions across pie, bar, and bubble modes.
    """)


@app.cell
def _(Composition, mo, mv):
    _comps = (
        "Fe2 O3",
        Composition("Li P O4"),
        dict(Co=20, Cr=20, Fe=20, Mn=20, Ni=20),
        dict(Ti=20, Zr=20, Nb=20, Mo=20, V=20),
    )
    _modes = ("pie", "bar", "bubble")
    _size = 100
    _widths = {mode: (1 + (mode == "bar")) * _size for mode in _modes}
    _h_stacks = [
        mo.hstack(
            [
                mv.composition(
                    composition=comp,
                    mode=mode,
                    style=f"width: {_widths[mode]}px; height: {_size}px;",
                )
                for mode in _modes
            ]
        )
        for comp in _comps
    ]
    mo.vstack(_h_stacks, align="center", gap=2)


@app.cell
def _(mo):
    mo.md("""
    ### Local Trajectory From Download
    Download a trajectory file once, cache it, and visualize it from
    local storage.
    """)


@app.cell
def _(Final, os, mv):
    matterviz_traj_dir_url: Final = "https://raw.githubusercontent.com/janosh/matterviz/6288721042/src/site/trajectories"

    _file_name = "flame-gold-cluster-55-atoms.h5"
    if not os.path.isfile(f"tmp/{_file_name}"):
        import urllib.request

        os.makedirs("tmp", exist_ok=True)
        urllib.request.urlretrieve(
            f"{matterviz_traj_dir_url}/{_file_name}", f"tmp/{_file_name}"
        )

    mv.trajectory(
        data_url=f"tmp/{_file_name}",
        display_mode="structure+plot",
    )
    return (matterviz_traj_dir_url,)


@app.cell
def _(mo):
    mo.md("""
    ### Remote Trajectory URL
    Render a trajectory directly from a remote URL with force vectors and bonds.
    """)


@app.cell
def _(matterviz_traj_dir_url, mv):
    _file_name = "Cr0.25Fe0.25Co0.25Ni0.25-mace-omat-qha.xyz.gz"
    mv.trajectory(
        data_url=f"{matterviz_traj_dir_url}/{_file_name}",
        display_mode="structure+plot",
        vector_scale=0.5,
        vector_color="#ff4444",
        bonding_strategy="electroneg_ratio",
        style="height: 560px;",
    )


@app.cell
def _(Final):
    matterviz_iso_dir_url: Final = "https://raw.githubusercontent.com/janosh/matterviz/550d96d2/src/site/isosurfaces"
    return (matterviz_iso_dir_url,)


@app.cell
def _():
    def iso_settings(
        volume_id: str, isovalue: float, opacity: float, *, show_negative: bool
    ) -> dict:
        """Layers-only matterviz IsosurfaceSettings: one blue (+) / red (-) layer on the
        volume named volume_id (matterviz names CHGCAR blocks "charge density", .cube
        grids "scalar").
        """
        layer = dict(isovalue=isovalue, color="#3b82f6", opacity=opacity, visible=True)
        layer |= dict(volume_id=volume_id)
        layer |= dict(show_negative=show_negative, negative_color="#ef4444")
        return {"layers": [layer], "wireframe": False, "halo": 0}

    return (iso_settings,)


@app.cell
def _(mo):
    mo.md("""
    ### Isosurface Rendering (CHGCAR)
    Load a VASP CHGCAR and render charge density isosurfaces.
    """)


@app.cell
def _(iso_settings, matterviz_iso_dir_url, mv):
    mv.structure(
        data_url=f"{matterviz_iso_dir_url}/Si-CHGCAR.gz",
        isosurface_settings=iso_settings(
            "charge density", 0.05, 0.6, show_negative=False
        ),
        style="height: 500px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### Molecular Orbital Isosurface
    Caffeine HOMO orbital lobes from a Gaussian .cube file.
    """)


@app.cell
def _(iso_settings, matterviz_iso_dir_url, mv):
    mv.structure(
        data_url=f"{matterviz_iso_dir_url}/caffeine-HOMO.cube.gz",
        isosurface_settings=iso_settings("scalar", 0.02, 0.7, show_negative=True),
        style="height: 500px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### Periodic Table Widget
    Element heatmap showing Pauling electronegativities.
    """)


@app.cell
def _(mv, np):
    import warnings

    from pymatgen.core import Element

    # Pauling electronegativity wherever pymatgen knows it: He, Ne, Ar and the
    # superheavy elements stay blank in the missing-data fill. Under a set height the
    # table narrows to fit.
    with warnings.catch_warnings():  # pymatgen warns per element without a value
        warnings.simplefilter("ignore")
        _x_vals = {elem.symbol: elem.X for elem in Element}
    _electronegativity = {sym: val for sym, val in _x_vals.items() if not np.isnan(val)}
    mv.periodic_table(
        heatmap_values=_electronegativity,
        color_scale="interpolateViridis",
        style="height: 480px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### 3D Scatter Plot
    Random 3D point cloud.
    """)


@app.cell
def _(np_rng, mv):
    mv.scatter_plot_3d(
        series=[
            {
                "x": np_rng.normal(0, 1, 50),
                "y": np_rng.normal(0, 1, 50),
                "z": np_rng.normal(0, 1, 50),
                "label": "Random points",
            }
        ],
        x_axis={"label": "x"},
        y_axis={"label": "y"},
        z_axis={"label": "z"},
        style="height: 500px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### Heatmap Matrix
    Element pair interaction strengths.
    """)


@app.cell
def _(mv):
    _elems = ["Fe", "O", "Li", "Mn"]
    mv.heatmap_matrix(
        x_items=_elems,
        y_items=_elems,
        values=[
            [1.0, 0.8, 0.3, 0.6],
            [0.8, 1.0, 0.2, 0.5],
            [0.3, 0.2, 1.0, 0.4],
            [0.6, 0.5, 0.4, 1.0],
        ],
        color_scale="interpolateBlues",
        style="height: 400px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### Space Group Bar Plot
    Distribution of space groups in a dataset.
    """)


@app.cell
def _(Structure, gzip, json, mv):
    from matterviz.utils import ROOT

    # Materials Project GGA(+U) entries from the docs site, with relaxed structures
    site_data = f"{ROOT}/../../src/site"
    _hull_path = f"{site_data}/convex-hull/quaternaries/Li-Co-Ni-O.json.gz"
    with gzip.open(_hull_path) as _file:
        _entries = json.load(_file)
    _space_groups = [
        Structure.from_dict(entry["structure"]).get_space_group_info()[1]
        for entry in _entries
    ]
    mv.spacegroup_bar_plot(data=_space_groups, style="height: 350px;")
    return (site_data,)


@app.cell
def _(mo):
    mo.md("""
    ### Chemical Potential Diagram
    Stability regions of all 492 Materials Project entries in Li-Fe-O chemical potential
    space.
    """)


@app.cell
def _(gzip, json, mv, site_data):
    with gzip.open(f"{site_data}/chempot-diagram/li-fe-o-entries.json.gz") as _file:
        _li_fe_o_entries = json.load(_file)
    mv.chem_pot_diagram(entries=_li_fe_o_entries, width=1000, height=500)


@app.cell
def _(mo):
    mo.md("""
    ### RDF Plot Widget
    Radial distribution function computed on-the-fly from the GaN structure.
    """)


@app.cell
def _(gan_struct, mv):
    mv.rdf_plot(
        gan_struct,
        cutoff=10,
        n_bins=80,
        style="height: 400px;",
    )


@app.cell
def _(mo):
    mo.md("""
    ### ASE Atoms MIME Rendering
    Display an ASE bulk structure via matterviz MIME auto-rendering.
    """)


@app.cell
def _(bulk):
    _ase_atoms = bulk("Al", "fcc", a=4.05)
    _ase_atoms *= (2, 2, 2)
    _ase_atoms


@app.cell
def _(mo):
    mo.md("""
    ### ASE Molecule MIME Rendering
    Display an ASE molecule via matterviz MIME auto-rendering.
    """)


@app.cell
def _(molecule):
    _ase_molecule = molecule("H2O")
    _ase_molecule.center(vacuum=3.0)
    _ase_molecule


@app.cell
def _(mo):
    mo.md("""
    ### PhonopyAtoms MIME Rendering
    Display a PhonopyAtoms structure via matterviz MIME auto-rendering.
    """)


@app.cell
def _(PhonopyAtoms):
    PhonopyAtoms(
        symbols=["Na", "Cl"],
        positions=[[0.0, 0.0, 0.0], [0.5, 0.5, 0.5]],
        cell=[[4, 0, 0], [0, 4, 0], [0, 0, 4]],
    )


@app.cell
def _(mo):
    mo.md("""
    ### Interfaces
    Lattice-match a GaAs film onto a Si substrate with pymatgen's
    `CoherentInterfaceBuilder` (Zur-McGill / ZSL superlattice search), then stack the
    strained slabs. Changing a Miller index reruns the lattice match; gap, vacuum,
    layer counts and termination only restack the cached match. MatterViz has its own
    TypeScript ZSL interface builder (`src/lib/interface`) that powers the web demo at
    [/structure/interface](https://matterviz.janosh.dev/structure/interface).
    """)


@app.cell
def _(mo, mv):
    _miller_options = {"(100)": (1, 0, 0), "(110)": (1, 1, 0), "(111)": (1, 1, 1)}
    substrate_miller = mo.ui.dropdown(
        _miller_options, value="(100)", label="Si substrate"
    )
    film_miller = mo.ui.dropdown(_miller_options, value="(100)", label="GaAs film")
    interface_gap = mo.ui.slider(1.0, 4.0, step=0.25, value=2.0, label="gap (Å)")
    interface_vacuum = mo.ui.slider(0, 20, step=1, value=10, label="vacuum (Å)")
    substrate_layers = mo.ui.slider(1, 4, value=2, label="substrate layers")
    film_layers = mo.ui.slider(1, 4, value=2, label="film layers")
    # one viewer the controls restack into, shown by a cell of its own: a widget made
    # per rerun replaces the whole viewer, which blanks for a moment on every step
    interface_viewer = mv.structure(style="height: 350px;")
    return (
        film_layers,
        film_miller,
        interface_gap,
        interface_vacuum,
        interface_viewer,
        substrate_layers,
        substrate_miller,
    )


@app.cell
def _(Lattice, Structure, film_miller, mo, substrate_miller):
    from pymatgen.analysis.interfaces.coherent_interfaces import (
        CoherentInterfaceBuilder,
    )

    _si_struct = Structure.from_spacegroup(
        "Fd-3m", Lattice.cubic(5.431), ["Si"], [[0, 0, 0]]
    )
    _gaas_struct = Structure.from_spacegroup(
        "F-43m", Lattice.cubic(5.653), ["Ga", "As"], [[0, 0, 0], [0.25, 0.25, 0.25]]
    )
    # cell boundary caches the ZSL match: only Miller index changes rerun this cell
    interface_builder = CoherentInterfaceBuilder(
        substrate_structure=_si_struct,
        film_structure=_gaas_struct,
        film_miller=film_miller.value,
        substrate_miller=substrate_miller.value,
        label_index=True,  # keep symmetry-equivalent but distinct terminations
    )
    _term_options = {
        f"{film_term} | {sub_term}": (film_term, sub_term)
        for film_term, sub_term in interface_builder.terminations
    }
    termination = mo.ui.dropdown(
        _term_options,
        value=next(iter(_term_options)),
        label="termination (film | substrate)",
    )
    return interface_builder, termination


@app.cell
def _(
    film_layers,
    film_miller,
    interface_builder,
    interface_gap,
    interface_vacuum,
    interface_viewer,
    mo,
    substrate_layers,
    substrate_miller,
    termination,
):
    _controls = [
        mo.hstack([substrate_miller, film_miller, termination], justify="start"),
        mo.hstack(
            [interface_gap, interface_vacuum, substrate_layers, film_layers],
            justify="start",
        ),
    ]
    if _zsl_matches := interface_builder.zsl_matches:
        # ZSL matches come sorted by area, so the first is the smallest supercell
        _interface = next(
            interface_builder.get_interfaces(
                termination.value,
                gap=interface_gap.value,
                vacuum_over_film=interface_vacuum.value,
                film_thickness=film_layers.value,
                substrate_thickness=substrate_layers.value,
            )
        )
        _von_mises = _interface.interface_properties["von_mises_strain"]
        interface_viewer.structure = _interface
        _summary = mo.md(
            f"**{len(_interface)} atoms** ({_interface.formula}), smallest of "
            f"{len(_zsl_matches)} ZSL matches: match area "
            f"{_zsl_matches[0].match_area:.1f} Å^2, von Mises film strain "
            f"{_von_mises:.2%}"
        )
    else:
        interface_viewer.structure = None
        _summary = mo.md("**No ZSL match** for this Miller pair, try another one.")
    mo.vstack([*_controls, _summary])


@app.cell
def _(interface_viewer):
    interface_viewer


@app.cell
def _(mo):
    mo.md("""
    ### Point Defects
    Enumerate the symmetry-distinct sites of SrTiO3 perovskite with pymatgen's
    `SpacegroupAnalyzer`, then create a vacancy, substitution or interstitial in an
    n x n x n supercell. The defect site (or, for vacancies, its nearest-neighbor
    shell) is highlighted via the widget's `highlighted_sites`.
    """)


@app.cell
def _(Lattice, Structure, mo, mv):
    from pymatgen.symmetry.analyzer import SpacegroupAnalyzer

    srtio3_host = Structure.from_spacegroup(
        "Pm-3m",
        Lattice.cubic(3.905),
        ["Sr", "Ti", "O"],
        [[0, 0, 0], [0.5, 0.5, 0.5], [0.5, 0.5, 0]],
    )
    _sym_struct = SpacegroupAnalyzer(srtio3_host).get_symmetrized_structure()
    _site_options = {
        f"{srtio3_host[group[0]].species_string} ({wyckoff}, x{len(group)})": group[0]
        for group, wyckoff in zip(
            _sym_struct.equivalent_indices, _sym_struct.wyckoff_symbols, strict=True
        )
    }
    defect_kind = mo.ui.dropdown(
        ["vacancy", "substitution", "interstitial"], value="vacancy", label="defect"
    )
    defect_site = mo.ui.dropdown(
        _site_options, value=next(iter(_site_options)), label="host site"
    )
    dopant = mo.ui.dropdown(
        ["La", "Nb", "Ba", "Ca", "Fe", "N", "F", "H", "Li"], value="La", label="dopant"
    )
    supercell_size = mo.ui.slider(1, 3, value=2, label="supercell n")
    interstitial_frac = mo.ui.array(
        [
            mo.ui.slider(0, 1, step=0.05, value=0.25, label=f"{axis} (host cell)")
            for axis in "abc"
        ]
    )
    # one viewer the controls update in place, like the interface one above
    defect_viewer = mv.structure(style="height: 400px;")
    return (
        defect_kind,
        defect_site,
        defect_viewer,
        dopant,
        interstitial_frac,
        srtio3_host,
        supercell_size,
    )


@app.cell
def _(
    defect_kind,
    defect_site,
    defect_viewer,
    dopant,
    interstitial_frac,
    mo,
    np,
    srtio3_host,
    supercell_size,
):
    _n_cells = supercell_size.value
    _defect_struct = srtio3_host * _n_cells
    _kind = defect_kind.value
    if _kind == "interstitial":
        # slider coords are fractions of one host cell, placed in the first cell
        _defect_struct.append(
            dopant.value, np.array(interstitial_frac.value) / _n_cells
        )
        _defect_idx = len(_defect_struct) - 1
        _nearest = min(
            nbr.nn_distance
            for nbr in _defect_struct.get_neighbors(_defect_struct[_defect_idx], r=6)
        )
        _highlighted = [_defect_idx]
        _info = f"{dopant.value} interstitial, nearest atom at {_nearest:.2f} Å"
    else:
        # supercell index of the chosen host site
        _target_frac = _defect_struct.lattice.get_fractional_coords(
            srtio3_host[defect_site.value].coords
        )
        _defect_idx = int(
            np.argmin(
                _defect_struct.lattice.get_all_distances(
                    _target_frac, _defect_struct.frac_coords
                )[0]
            )
        )
        _host_elem = _defect_struct[_defect_idx].species_string
        if _kind == "substitution":
            _defect_struct.replace(_defect_idx, dopant.value)
            _highlighted = [_defect_idx]
            _info = f"{dopant.value} on {_host_elem} site ({dopant.value}_{_host_elem})"
        else:
            _neighbors = [
                nbr
                for nbr in _defect_struct.get_neighbors(
                    _defect_struct[_defect_idx], r=3.5
                )
                if nbr.index != _defect_idx
            ]
            _shell_dist = min(nbr.nn_distance for nbr in _neighbors)
            _shell = {
                nbr.index for nbr in _neighbors if nbr.nn_distance < _shell_dist + 0.1
            }
            _defect_struct.remove_sites([_defect_idx])
            # indices after the removed site shift down by one
            _highlighted = sorted(idx - (idx > _defect_idx) for idx in _shell)
            _info = (
                f"{_host_elem} vacancy (V_{_host_elem}), {len(_shell)} nearest-"
                f"neighbor sites at {_shell_dist:.2f} Å highlighted"
            )
    _controls = [defect_kind, supercell_size]
    if _kind != "interstitial":
        _controls.append(defect_site)
    if _kind != "vacancy":
        _controls.append(dopant)
    # one sync for both, so the highlights never index into the previous structure
    with defect_viewer.hold_trait_notifications():
        defect_viewer.structure = _defect_struct
        defect_viewer.highlighted_sites = _highlighted
    mo.vstack(
        [
            mo.hstack(_controls, justify="start"),
            *([interstitial_frac.hstack()] if _kind == "interstitial" else []),
            mo.md(
                f"**{_info}** in {_n_cells}x{_n_cells}x{_n_cells} SrTiO3 supercell: "
                f"{_defect_struct.formula}, {len(_defect_struct)} atoms"
            ),
        ]
    )


@app.cell
def _(defect_viewer):
    defect_viewer


if __name__ == "__main__":
    app.run()
