# Use MatterViz in Jupyter and marimo

MatterViz's viewers and plots also run as notebook widgets via the [`matterviz`](https://pypi.org/project/matterviz) Python package (formerly `pymatviz`), built on [anywidget](https://anywidget.dev). The same widgets work in Jupyter, JupyterLab, marimo and VS Code notebooks.

```sh
pip install matterviz
```

<img src="/screenshots/marimo-widgets.webp" alt="marimo notebook rendering a pymatgen Structure and an ASE trajectory as interactive MatterViz widgets" style="display: block; width: min(100%, 560px); margin: 1em auto; border-radius: 6pt" />

## Pass it Python objects

```py
import matterviz as mv

mv.structure(struct)  # pymatgen Structure, ASE Atoms or PhonopyAtoms
mv.trajectory(frames)  # list of structures, or ASE / pymatgen trajectories
mv.composition("Fe2O3")
mv.scatter_plot(df, x="volume", y="energy", color="crystal_system")
```

Widget functions are named after their component in snake_case (`BrillouinZone` → `mv.brillouin_zone`, `ConvexHull` → `mv.convex_hull`), and their keyword arguments are the component's props. The widget classes live in `mv.widgets`, e.g. `mv.widgets.HistogramWidget`. Just importing `matterviz` makes pymatgen, ASE and phonopy objects render as widgets when they're the last value in a cell, so `struct` on its own shows the 3D viewer.

## Gallery

<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 22em), 1fr)); gap: 1em; margin-block: 1em">
  <figure style="margin: 0">
    <img src="https://github.com/janosh/matterviz/releases/download/v0.11.0/python-structure-forces.webp" alt="mv.structure drawing DFT and ML forces on wurtzite GaN as red and blue arrows" loading="lazy" style="width: 100%; border-radius: 6pt" />
    <figcaption><code>mv.structure</code> with per-site vectors such as DFT vs ML forces</figcaption>
  </figure>
  <figure style="margin: 0">
    <img src="https://github.com/janosh/matterviz/releases/download/v0.11.0/python-trajectory.webp" alt="mv.trajectory showing a rattled silicon supercell next to its energy per frame" loading="lazy" style="width: 100%; border-radius: 6pt" />
    <figcaption><code>mv.trajectory</code> with linked structure and property plots</figcaption>
  </figure>
  <figure style="margin: 0">
    <img src="https://github.com/janosh/matterviz/releases/download/v0.11.0/python-phonon-bands-dos.webp" alt="mv.bands_and_dos plotting NaCl phonon bands next to their density of states" loading="lazy" style="width: 100%; border-radius: 6pt" />
    <figcaption><code>mv.bands_and_dos</code> from pymatgen or phonopy objects</figcaption>
  </figure>
  <figure style="margin: 0">
    <img src="https://github.com/janosh/matterviz/releases/download/v0.11.0/python-periodic-table.webp" alt="mv.periodic_table heatmap of Pauling electronegativity" loading="lazy" style="width: 100%; border-radius: 6pt" />
    <figcaption><code>mv.periodic_table</code> heatmap of an element property</figcaption>
  </figure>
</div>

## Link widgets

Click a point in a scatter plot to show the matching structure:

```py
scatter = mv.scatter_plot(series=[{"x": steps, "y": energies}])
viewer = mv.structure(frames[0])
mv.link_selection(scatter, viewer, structures=frames)
```

## Export without a notebook

The same widgets render headless, so scripts, CI and agents can produce figures:

```py
widget.to_html("structure.html")  # standalone, still interactive
widget.to_img("structure.png", dpi=150)  # needs pip install matterviz[export]
mv.export_widgets({"a": w1, "b": w2}, "figures/", fmt="png")
```

## Open files from the JupyterLab file browser

No code needed: with `pip install matterviz-jupyterlab`, double-click a `.cif`, `POSCAR`, `XDATCAR`, `CHGCAR`, `.traj` or other supported file to open it in a MatterViz viewer tab.

<img src="https://github.com/janosh/matterviz/releases/download/v0.9.0/jupyterlab-file-viewer.webp" alt="Li10GeP2S12.cif opened from the JupyterLab file browser" style="display: block; width: min(100%, 800px); margin: 1em auto; border-radius: 6pt" loading="lazy" />

## More

- Examples: [tour of the package](https://github.com/janosh/matterviz/blob/main/extensions/python/examples/demo.py) (`# %%` cells for VS Code and Jupyter), [marimo](https://github.com/janosh/matterviz/blob/main/extensions/python/examples/marimo_demo.py)
- [MatterViz for Python docs](https://github.com/janosh/matterviz/blob/main/extensions/python/readme.md)
- [JupyterLab extension: formats and limits](https://github.com/janosh/matterviz/blob/main/extensions/jupyterlab/readme.md)
