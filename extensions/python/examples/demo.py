"""Tour of matterviz as a percent-format script. The `# %%` cells run one by one in
VS Code's interactive window, `jupytext --to ipynb demo.py` turns them into a Jupyter
notebook, and `uv run demo.py` runs the file top to bottom (widgets display only in
a notebook: a cell shows the widget its last expression returns).
"""

# /// script
# requires-python = ">=3.12"
# dependencies = ["ase", "matterviz>=0.11", "numpy", "pandas", "pymatgen"]
# ///

# %%
import numpy as np
import pandas as pd
from ase.build import bulk
from pymatgen.core import Lattice, Structure

import matterviz as mv
from matterviz.data import fe3co4_disordered, load_nacl_phonons


rng = np.random.default_rng(seed=0)


# %% [markdown]
# ## Structures
# Every widget takes pymatgen, ASE and phonopy structures or structure dicts as they
# are. Site properties that are 3-vectors (forces, magnetic moments) draw as arrows.


# %% wurtzite GaN with forces of two methods as arrows
wyckoff_coords = [[1 / 3, 2 / 3, 0], [1 / 3, 2 / 3, 0.375]]
hex_lattice = Lattice.hexagonal(3.19, 5.19)
gan = Structure.from_spacegroup("P6_3mc", hex_lattice, ["Ga", "N"], wyckoff_coords)
forces = rng.normal(scale=0.15, size=(len(gan), 3))
ml_forces = forces + rng.normal(scale=0.03, size=forces.shape)
mv.structure(
    gan.copy(site_properties={"force_DFT": forces, "force_ML": ml_forces}),
    vector_configs={"force_DFT": {"color": "red"}, "force_ML": {"color": "blue"}},
    style="height: 400px;",
)


# %% widget_grid lays out titled widgets: analyses MatterViz computes in the browser
si = bulk("Si", cubic=True)  # ASE Atoms
mv.widget_grid(
    {
        "Brillouin zone": mv.brillouin_zone(gan),
        "Radial distribution function": mv.rdf_plot(gan, cutoff=8),
        "X-ray diffraction": mv.xrd(structures={"GaN": gan, "Si": si}),
        "Partially occupied sites": mv.structure(fe3co4_disordered),
    },
    n_cols=2,
)


# %% [markdown]
# ## Trajectories and linked views


# %% a trajectory is a list of structures or of {"structure", **properties} frames
frames = []
for step in range(20):
    atoms = si.copy()
    atoms.rattle(stdev=0.01 * step, seed=0)  # same directions, growing amplitude
    displacements = atoms.positions - si.positions
    frames.append({"structure": atoms, "energy": 5 * (displacements**2).sum()})
mv.trajectory(frames, display_mode="structure+plot", style="height: 500px;")


# %% link_selection: clicking a scatter point shows that frame in the structure viewer
energy_scatter = mv.scatter_plot(
    [{"x": list(range(len(frames))), "y": [frame["energy"] for frame in frames]}],
    x_axis={"label": "Step"},
    y_axis={"label": "Energy (eV)"},
)
frame_viewer = mv.structure(si)
link = mv.link_selection(
    energy_scatter, frame_viewer, structures=[frame["structure"] for frame in frames]
)
energy_scatter.active_point = {"series_idx": 0, "point_idx": 10}  # what a click sets
mv.widget_grid({"Click a point": energy_scatter, "Frame": frame_viewer}, n_cols=2)


# %% [markdown]
# ## Periodic table and compositions


# %% element properties ship as a DataFrame of 118 elements x 47 columns
mv.periodic_table(
    mv.utils.element_data.electronegativity, color_scale="interpolateViridis"
)


# %% count_elements totals the elements of formulas, compositions or structures
metals = ["Li", "Na", "Mg", "Al", "Ti", "Mn", "Fe", "Co", "Ni", "Cu"]
formulas = [f"{metal}{anion}" for metal in metals for anion in ("O", "S", "N")]
formulas += [f"{metal}{ratio}" for metal in metals for ratio in ("2O", "2O3", "O2")]
formulas += [f"Li{metal}O2" for metal in metals[4:]] + ["LiFePO4", "Li2MnSiO4"]
element_counts = mv.count_elements(formulas, count_mode="occurrence")
mv.periodic_table(element_counts, color_scale={"type": "log"})


# %% the same counts as bars, most common first
mv.elements_hist(element_counts, max_elements=8, style="height: 350px;")


# %% one composition in each display mode
mv.widget_grid(
    {mode: mv.composition("LiFePO4", mode=mode) for mode in ("pie", "bar", "bubble")}
)


# %% chemical systems by number of elements, the rarest folded into "Other"
mv.chem_sys_hierarchy(formulas, kind="treemap", max_children=[0, 20])


# %% [markdown]
# ## Phonons and phase stability


# %% bands and DOS take pymatgen and phonopy objects or their dicts (NaCl demo data)
phonons = load_nacl_phonons()
bands_and_dos = mv.bands_and_dos(
    phonons["bands"], phonons["dos"], style="height: 450px;"
)
bands_and_dos


# %% site-projected DOS split by element
mv.dos(phonons["dos"], project="element", stack=True, style="height: 350px;")


# %% convex hull of entries with total energies (eV), or a pymatgen PhaseDiagram
li_fe_o_energies = {
    "Li": -1.9, "Fe": -4.2, "O": -3.0, "Li2O": -15.8, "FeO": -13.0, "Fe2O3": -33.0,
    "Fe3O4": -46.0, "LiFeO2": -25.0, "Li5FeO4": -58.0, "LiFe5O8": -92.0,
    "LiFeO3": -29.5, "Li2FeO3": -36.0, "LiFe2O4": -44.0, "Li3FeO3": -40.5,
}  # fmt: skip
convex_hull = mv.convex_hull(
    [{"composition": key, "energy": val} for key, val in li_fe_o_energies.items()],
    show_unstable_labels=True,
    style="height: 500px;",
)
convex_hull


# %% [markdown]
# ## Dataset plots
# Functions that reduce tabular data with NumPy and pandas, here on synthetic DFT
# formation energies and their ML predictions with uncertainties.


# %% parity plot colored by point density, MAE and R² computed in the browser
n_samples = 2_000
df = pd.DataFrame({"DFT": rng.normal(-1, 1, n_samples)})  # eV/atom
df["std"] = rng.uniform(0.05, 0.3, n_samples)
df["ML"] = df["DFT"] + rng.normal(0, df["std"])
crystal_systems = ["cubic", "hexagonal", "tetragonal", "orthorhombic"]
df["crystal system"] = rng.choice(crystal_systems, n_samples, p=[0.4, 0.3, 0.2, 0.1])
stabilities = ["stable", "metastable", "unstable"]
df["stability"] = pd.cut(df["DFT"], [-np.inf, -1.5, -0.5, np.inf], labels=stabilities)
mv.density_scatter(df["DFT"], df["ML"], marginals="histogram", style="height: 450px;")


# %% distributions per group: overlaid histograms and raincloud plots
abs_errors = dict(list((df["ML"] - df["DFT"]).abs().groupby(df["crystal system"])))
x_axis = {"label": "Absolute error (eV/atom)"}
mv.widget_grid(
    {
        "histogram": mv.histogram(abs_errors, bins=40, x_axis=x_axis),
        "rainclouds": mv.rainclouds(abs_errors, x_axis=x_axis),
    },
    n_cols=2,
)


# %% co-occurrence of two columns
mv.sankey(df["crystal system"], df["stability"], label_text="label+percent")


# %% classification: is a material below -1 eV/atom, by DFT and by the model?
is_stable = df["DFT"] < -1
scores = {"ML": -df["ML"], "noisier ML": -df["ML"] + rng.normal(0, 0.5, n_samples)}
mv.widget_grid(
    {
        "confusion_matrix": mv.confusion_matrix(is_stable, df["ML"] < -1),
        "roc_curve": mv.roc_curve(is_stable, scores),
    },
    n_cols=2,
)


# %% uncertainty calibration
mv.qq_gaussian(df["DFT"], df["ML"], df["std"])


# %% [markdown]
# ## Export
# Widgets export without a notebook frontend, e.g. in scripts and CI.


# %%
out_dir = "matterviz-demo"
convex_hull.to_html(f"{out_dir}/convex-hull.html")  # standalone interactive page
restored_hull = mv.from_json(convex_hull.to_json())  # an equal widget from JSON

# static images render in headless Chromium, which needs
# `pip install 'matterviz[export]' && playwright install chromium`
export_images = False
if export_images:
    bands_and_dos.to_img(f"{out_dir}/phonons.svg")
    figures = {"convex-hull": convex_hull, "phonons": bands_and_dos}
    mv.export_widgets(figures, out_dir, fmt="png")  # many widgets in one browser


# %% [markdown]
# ## Auto-display
# In a notebook, importing matterviz renders pymatgen, ASE and phonopy objects that
# end a cell as widgets (`mv.notebook_mode(on=False)` turns that off).


# %% pymatgen Structure
gan


# %% ASE Atoms
si * (2, 2, 2)
