# Use MatterViz in Jupyter and marimo

MatterViz's viewers and plots also run as notebook widgets via [`pymatviz`](https://github.com/janosh/pymatviz), built on [anywidget](https://anywidget.dev). The same widgets work in Jupyter, JupyterLab, marimo and VS Code notebooks.

```sh
pip install pymatviz
```

<img src="/screenshots/marimo-widgets.webp" alt="marimo notebook rendering a pymatgen Structure and an ASE trajectory as interactive MatterViz widgets" style="display: block; width: min(100%, 560px); margin: 1em auto; border-radius: 6pt" />

## Pass it Python objects

```py
import pymatviz as pmv

pmv.structure(struct)  # pymatgen Structure, ASE Atoms or PhonopyAtoms
pmv.trajectory(frames)  # list of structures, or ASE / pymatgen trajectories
pmv.composition("Fe2O3")
pmv.scatter_plot(df, x="volume", y="energy", color="crystal_system")
```

Most widgets are also named after their component in snake_case (`BrillouinZone` → `pmv.brillouin_zone`, `ConvexHull` → `pmv.convex_hull`), and their keyword arguments are the component's props. Every widget class lives in `pmv.widgets`, e.g. `pmv.widgets.HistogramWidget`, since `pmv.histogram`, `pmv.rdf_plot` and `pmv.xrd_plot` are pymatviz's plotly functions. Just importing `pymatviz` makes pymatgen, ASE and phonopy objects render as widgets when they're the last value in a cell, so `struct` on its own shows the 3D viewer.

## Link widgets

Click a point in a scatter plot to show the matching structure:

```py
scatter = pmv.scatter_plot(series=[{"x": steps, "y": energies}])
viewer = pmv.structure(frames[0])
pmv.widgets.link_selection(scatter, viewer, structures=frames)
```

## Export without a notebook

The same widgets render headless, so scripts, CI and agents can produce figures:

```py
widget.to_html("structure.html")  # standalone, still interactive
widget.to_img("structure.png", dpi=150)  # needs pip install pymatviz[export]
pmv.export_widgets({"a": w1, "b": w2}, "figures/", fmt="png")
```

## Open files from the JupyterLab file browser

No code needed: with `pip install matterviz-jupyterlab`, double-click a `.cif`, `POSCAR`, `XDATCAR`, `CHGCAR`, `.traj` or other supported file to open it in a MatterViz viewer tab.

<img src="https://github.com/janosh/matterviz/releases/download/v0.9.0/jupyterlab-file-viewer.webp" alt="Li10GeP2S12.cif opened from the JupyterLab file browser" style="display: block; width: min(100%, 800px); margin: 1em auto; border-radius: 6pt" loading="lazy" />

## More

- Example notebooks: [Jupyter](https://github.com/janosh/pymatviz/blob/main/examples/widgets/jupyter_demo.ipynb), [marimo](https://github.com/janosh/pymatviz/blob/main/examples/widgets/marimo_demo.py), [VS Code interactive](https://github.com/janosh/pymatviz/blob/main/examples/widgets/vscode_interactive_demo.py)
- [pymatviz widget docs](https://github.com/janosh/pymatviz/blob/main/readme.md#interactive-widgets)
- [JupyterLab extension: formats and limits](https://github.com/janosh/matterviz/blob/main/extensions/jupyterlab/readme.md)
