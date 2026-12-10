# MatterViz for Python

[![PyPI](https://img.shields.io/pypi/v/matterviz?logo=pypi&logoColor=white)](https://pypi.org/project/matterviz)
[![Python 3.12+](https://img.shields.io/badge/Python-3.12+-blue.svg?logo=python&logoColor=white)](https://python.org/downloads)
[![Zenodo](https://img.shields.io/badge/DOI-10.5281/zenodo.10456384-blue?logo=Zenodo&logoColor=white)](https://zenodo.org/records/10456384)

Interactive [MatterViz](https://github.com/janosh/matterviz) widgets for materials informatics in [Jupyter](https://jupyter.org), [marimo](https://marimo.io) and VS Code notebooks, powered by [anywidget](https://anywidget.dev). Formerly [pymatviz](https://github.com/janosh/pymatviz): see the [changelog](changelog.md) for what changed.

## Installation

```sh
pip install matterviz
```

Extras: `matterviz[clustering]` (scikit-learn; UMAP projections also need `umap-learn`) and `matterviz[export]` (Playwright, for static image export).

## How it works

Every plot function returns a MatterViz widget. Algorithms run once, in MatterViz's TypeScript in the browser: XRD patterns, RDFs, coordination numbers, space groups, convex hulls, Brillouin zones and k-paths are computed from the structures and entries a widget syncs. Python adapts inputs, reduces data with NumPy and pandas, and exports.

Structures are pymatgen-layout dicts. pymatgen, ASE and phonopy objects (structures, trajectories, band structures, DOS, XRD patterns, phase diagrams, compositions) are accepted anywhere and converted on input. None of them is a dependency: matterviz recognizes them by class name and never imports them itself.

```py
import matterviz as mv

mv.structure(structure)  # pymatgen Structure, ASE Atoms, PhonopyAtoms or dict
mv.trajectory([struct1, struct2])  # or a pymatgen Trajectory, ASE frames, ...
mv.xrd_plot({"NaCl": nacl, "Si": si})  # patterns computed in the browser
mv.composition("Fe2O3")
```

MatterViz components have a function of the same name in snake_case (`ScatterPlot` → `mv.scatter_plot`, `BrillouinZone` → `mv.brillouin_zone`), except `Bands` (`mv.band_structure`) and `IsobaricBinaryPhaseDiagram` (`mv.phase_diagram`). `TernaryPlot`, `IsobaricTernaryPhaseDiagram`, `NebPlot`, `EosPlot` and `PhononModeExplorer` have no Python function yet. The widget classes live in `matterviz.widgets` for type hints and `isinstance` checks. In notebooks, importing `matterviz` renders pymatgen, ASE and phonopy objects as widgets: toggle it with [`notebook_mode(on=False)`](matterviz/notebook.py).

## Export

Widgets export without a notebook frontend, e.g. in scripts, CI and agent workflows:

```py
widget.to_html("structure.html")  # standalone interactive page
widget.to_img("structure.png", dpi=150)  # PNG/JPEG/SVG/PDF via headless Chromium
widget.describe()  # machine-readable facts: counts, ranges, formula, chemical system
widget.render_report()  # headless render health check: blank fraction, warnings
widget.to_json("structure.json")  # mv.from_json("structure.json") restores it
```

`mv.export_widgets({name: widget}, "figures/", fmt="png")` renders up to 4 widgets concurrently in one headless browser. `to_img` and `render_report` need `pip install 'matterviz[export]' && playwright install chromium`.

## Functions

| Area                   | Functions                                                                                                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Periodic table         | [`ptable_heatmap`](matterviz/ptable.py), [`ptable_heatmap_splits`](matterviz/ptable.py), [`ptable_hists`](matterviz/ptable.py), [`ptable_scatter`](matterviz/ptable.py)                                                              |
| Structures             | [`structure`](matterviz/widgets/structure.py), [`trajectory`](matterviz/widgets/trajectory.py), [`brillouin_zone`](matterviz/widgets/brillouin_zone.py)                                                                              |
| Diffraction and RDFs   | [`xrd_plot`](matterviz/xrd.py), [`rdf_plot`](matterviz/widgets/rdf_plot.py)                                                                                                                                                          |
| Coordination           | [`coordination_bar_plot`](matterviz/coordination.py), [`coordination_cutoff_plot`](matterviz/widgets/coordination_cutoff_plot.py)                                                                                                    |
| Phonons and electrons  | [`phonon_dos`](matterviz/phonons.py), [`band_structure`](matterviz/widgets/band_structure.py), [`bands_and_dos`](matterviz/widgets/bands_and_dos.py)                                                                                 |
| Hierarchies            | [`chem_sys_hierarchy`](matterviz/hierarchy.py), [`chem_env_hierarchy`](matterviz/hierarchy.py), [`spacegroup_sunburst`](matterviz/widgets/spacegroup_sunburst.py)                                                                    |
| Bars and flows         | [`spacegroup_bar_plot`](matterviz/widgets/spacegroup_bar.py), [`sankey`](matterviz/sankey.py)                                                                                                                                        |
| Distributions          | [`histogram`](matterviz/histogram.py), [`elements_hist`](matterviz/histogram.py), [`rainclouds`](matterviz/rainclouds.py)                                                                                                            |
| Scatter                | [`density_scatter`](matterviz/scatter.py), [`density_hexbin`](matterviz/scatter.py)                                                                                                                                                  |
| Browser-side overlays  | `ScatterPlotWidget` props computed in MatterViz from the visible series: `parity` (y = x, least-squares fit, MAE/R² badge), `point_density` (KDE colors), `marginals` (histogram, KDE, CDF or rug strips, also on `HistogramWidget`) |
| Uncertainty            | [`qq_gaussian`](matterviz/uncertainty.py), [`error_decay_with_uncert`](matterviz/uncertainty.py)                                                                                                                                     |
| Classification         | [`confusion_matrix`](matterviz/classify.py), [`roc_curve`](matterviz/classify.py), [`precision_recall_curve`](matterviz/classify.py)                                                                                                 |
| Composition clustering | [`cluster_compositions`](matterviz/cluster.py), [`magpie_featurize`](matterviz/cluster.py), [`one_hot_encode`](matterviz/cluster.py)                                                                                                 |

Plot functions take data as arrays or pandas Series (e.g. `df["col"]`): a Series' name labels its axis, curve or legend entry, and Series pair with each other by index label. `cluster_compositions` embeds compositions (one-hot element fractions, Magpie features, an array of precomputed embeddings or any callable) and projects them to 2D or 3D (PCA, t-SNE, UMAP, Isomap, kernel PCA):

```py
import pandas as pd
import matterviz as mv

df_comp = pd.DataFrame(
    {"composition": ["Fe2O3", "Al2O3", "SiO2", "TiO2"], "prop": [1, 2, 3, 4]}
)
mv.cluster_compositions(
    df_comp["composition"],
    properties=df_comp["prop"],
    embedding_method="one-hot",
    projection="pca",
)
```

## Examples

- [Jupyter demo](examples/widgets/jupyter_demo.ipynb), [marimo demo](examples/widgets/marimo_demo.py), [VS Code interactive demo](examples/widgets/vscode_interactive_demo.py)
- [Notebook display](examples/notebook_display.py): pymatgen, ASE and phonopy objects rendered as widgets

> [!TIP]
> The [MatterViz VS Code extension](https://marketplace.visualstudio.com/items?itemName=janosh.matterviz) renders the same viewers for local and remote files in editor tabs.

## Development

Tests run against a local MatterViz build: run `pnpm build:anywidget` in the repo root, then `export MATTERVIZ_ANYWIDGET_DIR=$PWD/extensions/anywidget/build` and `uv run --no-project pytest` in `extensions/python`. Widget traits are generated from MatterViz's widget model schema (`matterviz/widgets/_schema_traits.py`): regenerate them with `PYTHONPATH=. uv run --no-project tests/widgets/test_js_prop_parity.py` after changing component props.

## How to cite

Cite the [Zenodo record](https://zenodo.org/badge/latestdoi/340898532) using the following BibTeX entry:

```bib
@software{riebesell_pymatviz_2022,
  title = {Pymatviz: visualization toolkit for materials informatics},
  author = {Riebesell, Janosh and Yang, Haoyu and Goodall, Rhys and Baird, Sterling G.},
  date = {2022-10-01},
  year = {2022},
  doi = {10.5281/zenodo.7486816},
  url = {https://github.com/janosh/pymatviz},
  note = {10.5281/zenodo.7486816 - https://github.com/janosh/pymatviz},
  urldate = {2023-01-01}, % optional, replace with your date of access
  version = {0.8.2}, % replace with the version you use
}
```

## Papers using MatterViz for Python (as pymatviz)

Sorted by citation count ([OpenAlex](https://openalex.org)), then year. Last updated 2026-12-08. Additions [via PR](https://github.com/janosh/matterviz/edit/main/extensions/python/readme.md) welcome.

1. Ilyes Batatia, Philipp Benner, Yuan Chiang et al. (2025). [A foundation model for atomistic materials chemistry](https://doi.org/10.1063/5.0297006) (cited by 1440)
1. Claudio Zeni, Robert Pinsler, Daniel Zügner et al. (2025). [A generative model for inorganic materials design](https://doi.org/10.1038/s41586-025-08628-5) (cited by 1311)
1. Han Yang, Chenxi Hu, Yichi Zhou et al. (2024). [MatterSim: A Deep Learning Atomistic Model Across Elements, Temperatures and Pressures](https://arxiv.org/abs/2405.04967) (cited by 672)
1. Matthew K. Horton, Patrick Huck, Ruo Xi Yang et al. (2025). [Accelerated data-driven materials science with the Materials Project](https://doi.org/10.1038/s41563-025-02272-0) (cited by 660)
1. Luis Barroso-Luque, Muhammed Shuaibi, Xiang Fu et al. (2026). [The Open Materials 2024 (OMat24) inorganic materials dataset and models](https://doi.org/10.1038/s43588-026-00996-w) (cited by 628)
1. Janosh Riebesell, Rhys E. A. Goodall, Philipp Benner et al. (2025). [A framework to evaluate machine learning crystal stability predictions](https://doi.org/10.1038/s42256-025-01055-1) (cited by 546)
1. Aaron D. Kaplan, Runze Liu, Ji Qi et al. (2025). [A Foundational Potential Energy Surface Dataset for Materials](https://arxiv.org/abs/2503.04070) (cited by 238)
1. Chi Chen, Dan Thien Nguyen, Shannon Lee et al. (2024). [Accelerating Computational Materials Discovery with Machine Learning and Cloud High-Performance Computing: from Large-Scale Screening to Experimental Validation](https://doi.org/10.1021/jacs.4c03849) (cited by 215)
1. Kangming Li, Andre Niyongabo Rubungo, Xiangyun Lei et al. (2025). [Probing out-of-distribution generalization in machine learning for materials](https://doi.org/10.1038/s43246-024-00731-w) (cited by 181)
1. Haochen Yu, Matteo Giantomassi, Giuliana Materzanini et al. (2024). [Systematic assessment of various universal machine-learning interatomic potentials](https://doi.org/10.1002/mgea.58) (cited by 103)
1. Yingheng Tang, Wenbin Xu, Jie Cao et al. (2026). [A multimodal large language model for materials science](https://doi.org/10.1038/s42256-026-01214-y) (cited by 98)
1. Marco Gibaldi, Anna Kapeliukha, Andrew White et al. (2025). [MOSAEC-DB: a comprehensive database of experimental metal–organic frameworks with verified chemical accuracy suitable for molecular simulations](https://doi.org/10.1039/d4sc07438f) (cited by 68)
1. Yuhao Zhou, Yiheng Wang, Xuming He et al. (2025). [Scientists' First Exam: Probing Cognitive Abilities of MLLM via Perception, Understanding, and Reasoning](https://doi.org/10.52202/085713-0562) (cited by 59)
1. Hyunsoo Park, Aron Walsh (2026). [Guiding generative models to uncover diverse and novel crystals via reinforcement learning](https://doi.org/10.1038/s42256-026-01262-4) (cited by 52)
1. Aakash Ashok Naik, Christina Ertural, Nidal Dhamrait et al. (2023). [A Quantum-Chemical Bonding Database for Solid-State Materials](https://doi.org/10.1038/s41597-023-02477-5) (cited by 52)
1. Alin M. Elena, Prathami Divakar Kamath, Théo Jaffrelot Inizan et al. (2025). [Machine learned potential for high-throughput phonon calculations of metal—organic frameworks](https://doi.org/10.1038/s41524-025-01611-8) (cited by 51)
1. Hendrik Kraß, Ju Huang, Seyed Mohamad Moosavi (2025). [MOFSimBench: evaluating universal machine learning interatomic potentials in metal-organic framework molecular modeling](https://doi.org/10.1038/s41524-025-01872-3) (cited by 50, [pymatviz import](https://github.com/AI4ChemS/mofsim-bench/blob/8f6988c/mof_benchmark/analysis/plot/dataset.ipynb?plain=1#L18))
1. Matthew C. Kuner, Aaron D. Kaplan, Kristin Aslaug Persson et al. (2025). [MP-ALOE: an r2SCAN dataset for universal machine learning interatomic potentials](https://doi.org/10.1038/s41524-025-01834-9) (cited by 49)
1. Yuan Chiang, Tobias Kreiman, Christine Zhang et al. (2025). [MLIP Arena: Advancing Fairness and Transparency in Machine Learning Interatomic Potentials via an Open, Accessible Benchmark Platform](https://doi.org/10.52202/085713-4410) (cited by 48)
1. Siddharth Betala, Samuel P. Gleason, Ali Ramlaoui et al. (2026). [LeMat-GenBench: a unified evaluation framework for crystal generative models](https://doi.org/10.1038/s41524-026-02342-0) (cited by 47, [pymatviz import](https://github.com/LeMaterial/lemat-genbench/blob/2a708c8/validity_comparison_results/analysis/structure_comparison.ipynb?plain=1#L14))
1. Théo Cavignac, Jonathan Schmidt, Pierre-Paul De Breuck et al. (2026). [AI-Driven expansion and application of the Alexandria database](https://doi.org/10.1088/2515-7639/ae6620) (cited by 46)
1. Fei Shuang, Zixiong Wei, Kai Liu et al. (2025). [Universal machine learning interatomic potentials poised to supplant DFT in modeling general defects in metals and random alloys](https://doi.org/10.1088/2632-2153/adea2d) (cited by 46)
1. Orion Cohen, Janosh Riebesell, Rhys E. A. Goodall et al. (2025). [TorchSim: an efficient atomistic simulation engine in PyTorch](https://doi.org/10.1088/3050-287x/ae1799) (cited by 42)
1. Félix Therrien, Jamal Abou Haibeh, Divya Sharma et al. (2026). [OBELiX: a curated dataset of crystal structures and experimentally measured ionic conductivities for lithium solid-state electrolytes](https://doi.org/10.1039/d5dd00441a) (cited by 35)
1. Hui Zheng, Eric Sivonxay, Rasmus Christensen et al. (2024). [The ab initio non-crystalline structure database: empowering machine learning to decode diffusivity](https://doi.org/10.1038/s41524-024-01469-2) (cited by 35)
1. Nutth Tuchinda, Gregory B. Olson, Christopher A. Schuh (2025). [Grain boundary segregation and embrittlement of aluminum binary alloys from first principles](https://doi.org/10.1016/j.actamat.2025.121058) (cited by 31)
1. Juno Nam, Sulin Liu, Gavin A. Winter et al. (2025). [Flow matching for accelerated simulation of atomic transport in crystalline materials](https://doi.org/10.1038/s42256-025-01125-4) (cited by 26)
1. Janosh Riebesell, Todd Wesley Surta, Rhys E. A. Goodall et al. (2024). [Discovery of high-performance dielectric materials with machine-learning-guided search](https://doi.org/10.1016/j.xcrp.2024.102241) (cited by 26, [pymatviz usage](https://github.com/janosh/dielectrics/blob/0b77a25/dielectrics/plots/own_data_eda.py#L195))
1. Thomas Warford, Fabian L. Thiemann, Gábor Csányi (2026). [Better without U: impact of selective Hubbard U correction on foundational MLIPs](https://doi.org/10.1088/2632-2153/ae6be5) (cited by 22)
1. Ryan Nduma, Hyunsoo Park, Aron Walsh (2025). [Crystalyse: a multi-tool agent for materials design](https://arxiv.org/abs/2512.00977) (cited by 18)
1. Omar Allam, Brook Wander, Sungyeon Kim et al. (2026). [AQCat25: unlocking spin-aware, high-fidelity machine learning potentials for heterogeneous catalysis](https://doi.org/10.1038/s41524-026-02099-6) (cited by 17)
1. Mohammed Al-Fahdi, Riccardo Rurali, Jianjun Hu et al. (2025). [Accelerated discovery of extreme lattice thermal conductivity by crystal graph attention networks and chemical bonding](https://doi.org/10.1038/s41524-025-01871-4) (cited by 17)
1. Li-Ming Wu, Wenbing Huang, Rui Jiao et al. (2026). [Siamese foundation models for crystal structure prediction](https://doi.org/10.1038/s41467-026-72362-3) (cited by 16)
1. Giulio Benedini, Antoine Loew, Matti Hellström et al. (2025). [Universal machine learning potentials for systems with reduced dimensionality](https://doi.org/10.1088/3050-287x/ae1208) (cited by 16)
1. Keqiang Yan, Montgomery Bohde, Andrii Kryvenko et al. (2025). [A Materials Foundation Model via Hybrid Invariant-Equivariant Architectures](https://arxiv.org/abs/2503.05771) (cited by 14)
1. Anyang Peng, Xinzijian Liu, Min Guo et al. (2025). [The OpenLAM Challenges: LAM Crystal Philately competition](https://doi.org/10.1088/2632-2153/add3bf) (cited by 13)
1. Ali Ramlaoui, Martin Siron, Inel Djafar et al. (2025). [LeMat-Traj: A Scalable and Unified Dataset of Materials Trajectories for Atomistic Modeling](https://arxiv.org/abs/2508.20875) (cited by 13)
1. Haoming Howard Li, Qian Chen, Gerbrand Ceder et al. (2024). [Voltage Mining for (De)lithiation-Stabilized Cathodes and a Machine Learning Model for Li-Ion Cathode Voltage](https://doi.org/10.1021/acsami.4c15742) (cited by 11)
1. Andrea Giunto, Yuxing Fei, Pragnay Nevatia et al. (2026). [Accurate SEM-EDS quantification, automation, and machine learning enable high-throughput compositional characterization of powders](https://doi.org/10.1038/s41467-026-76633-x) (cited by 9)
1. Marco Gibaldi, Jun Hong Luo, Andrew J. White et al. (2025). [Generalizable classification of crystal structure error types using graph attention networks](https://doi.org/10.1039/d5ta05426e) (cited by 9)
1. Nutth Tuchinda, Gregory B. Olson, Christopher A. Schuh (2025). [A grain boundary embrittlement genome for substitutional cubic alloys](https://doi.org/10.1063/5.0264543) (cited by 8)
1. Anthony Onwuli, Keith T. Butler, Aron Walsh (2024). [Ionic species representations for materials informatics](https://doi.org/10.1063/5.0227009) (cited by 8)
1. Aakash Ashok Naik, Nidal Dhamrait, Katharina Ueltzen et al. (2026). [A Critical Assessment of Bonding Descriptors for Predicting Materials Properties](https://doi.org/10.1002/aidi.70129) (cited by 6, [pymatviz import](https://github.com/DigiMatChem/paper-ml-with-lobster-descriptors/blob/5b4f92d/notebooks/misc/dataset_overview.ipynb?plain=1#L61))
1. Jonas Grandel, Philipp Benner, Janine George (2026). [Targeted fine-tuning of machine-learning interatomic potentials for phonons and phase transitions](https://doi.org/10.1038/s41524-026-02338-w) (cited by 5)
1. Janine George, Matthew K. Horton, Aaron D. Kaplan et al. (2026). [pymatgen: 15 years of community growth, new functionality, and future prospects](https://arxiv.org/abs/2610.23538) (cited by 4)
1. Haewon Kim, Taekgi Lee, Seongeun Hong et al. (2026). [Data-driven prediction of ionic conductivity in solid-state electrolytes with machine learning and large language models](https://doi.org/10.1063/5.0307954) (cited by 3)
1. Ke-Xin Pang, Ze-Feng Gao, Yan Gao et al. (2026). [Crystoria: A Large-Scale Crystal Dataset Linking Thermodynamic and Dynamical Stability for Materials AI](https://arxiv.org/abs/2610.38195) (cited by 2)
1. Diego Valero Garzón, Lauri Himanen, Luísa Andrade et al. (2026). [ML-guided screening of chalcogenide perovskites as solar energy materials](https://doi.org/10.1039/d6fd00030d) (cited by 2, [pymatviz import](https://github.com/GarzonDiegoFEUP/chalcogenide-perovskite-screening/blob/d996341/chalcogenide_perovskite_screening/plots.py#L316))
1. Eric Kolor, Edoardo E. Magnone, Muhammad Harussani Moklis et al. (2026). [Hydrogen permeability prediction in palladium alloys and virtual screening of B2 phase-stabilized Pd(100-x-y)CuxMy ternary alloys using machine learning](https://doi.org/10.1016/j.mtcomm.2026.114875) (cited by 1)
1. Luc Walterbos, Alex McEwan, Ravindra Shinde et al. (2026). [Spin-Polarised Electronic Structure and Chemical Bonding Data for 2,500+ Halide Double Perovskites](https://doi.org/10.1038/s41597-026-08649-3) (cited by 1)
1. Ying Zhang, Yuxin Gong, Xuebing Han et al. (2026). [Data-Efficient Discovery of Al-Doped Li2ZrCl6 Solid Electrolytes via a Transfer-Learned Graph Network with Fractional Occupancy Encoding](https://doi.org/10.1088/1742-6596/3354/1/012107)
1. Jiyoon Kim, Chuhong Wang, Aayush R. Singh et al. (2026). [AQVolt26: High-Temperature r²SCAN Halide Dataset for Universal ML Potentials and Solid-State Batteries](https://arxiv.org/abs/2604.02524)
1. A Denisenko (2026). [Accelerating ab initio atomic relaxations using machine-learning interatomic potentials](https://thesis.dial.uclouvain.be/handle/2078.2/51171) (master's thesis)
1. Daniel W. Davies, Keith T. Butler, Adam J. Jackson et al. (2024). [SMACT: Semiconducting Materials by Analogy and Chemical Theory](https://github.com/WMD-group/SMACT) (code)
1. Jack Douglas Sundberg (2022). [A New Framework for Material Informatics and Its Application Toward Electride-Halide Material Systems](https://cdr.lib.unc.edu/concern/dissertations/r494vw405) (PhD thesis)
