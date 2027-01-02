# MatterViz for Python

[![PyPI](https://img.shields.io/pypi/v/matterviz?logo=pypi&logoColor=white)](https://pypi.org/project/matterviz)
[![Python 3.12+](https://img.shields.io/badge/Python-3.12+-blue.svg?logo=python&logoColor=white)](https://python.org/downloads)
[![CI](https://github.com/janosh/matterviz/actions/workflows/ci.yml/badge.svg)](https://github.com/janosh/matterviz/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/Read-the%20docs-blue?logo=googledocs&logoColor=white)](https://matterviz.org/guides/notebooks)
[![DOI](https://img.shields.io/badge/DOI-10.5281%2Fzenodo.17094509-blue)](https://doi.org/10.5281/zenodo.17094509)

Interactive [MatterViz](https://matterviz.org) widgets for materials science in [Jupyter](https://jupyter.org), [marimo](https://marimo.io) and VS Code notebooks, built on [anywidget](https://anywidget.dev): crystal structures, trajectories, periodic tables, phase diagrams, band structures, spectra and a 2D/3D plotting library. Formerly `pymatviz`: the [changelog](https://github.com/janosh/matterviz/blob/main/extensions/python/changelog.md) lists what changed.

## Installation

```sh
pip install matterviz
```

Static image export needs the `export` extra and a headless Chromium: `pip install 'matterviz[export]' && playwright install chromium`.

## Quick start

```py
import matterviz as mv

# a pymatgen Structure, ASE Atoms, PhonopyAtoms or dict
mv.structure(mv.data.fe3co4_disordered)
mv.periodic_table(heatmap_values={"Fe": 42, "O": 100, "Li": 15})
```

Each function returns a widget that displays as the last value in a notebook cell. MatterViz components have a function of the same name in snake_case (`BrillouinZone` → `mv.brillouin_zone`), and the widget classes live in `matterviz.widgets`. pymatgen, ASE and phonopy objects are accepted anywhere and converted on input, though none of them is a dependency. In notebooks, importing `matterviz` also renders those objects as widgets on their own: turn that off with `mv.notebook_mode(on=False)`.

Algorithms (XRD patterns, RDFs, space groups, convex hulls, Brillouin zones, ...) run in MatterViz's TypeScript in the browser. Python adapts inputs, reduces tabular data with NumPy and pandas, and exports.

## Package test coverage

Run `uv run --no-project -m pytest --cov=my_pkg --cov-report=json` with pytest-cov installed, then open the report in a notebook.

```py
import matterviz as mv

mv.pkg_hierarchy("my_pkg", coverage="coverage.json")
```

Area counts source lines excluding blanks and comments. The tree skips hidden entries and symlinks inside the package. Set `kind="sunburst"` for rings.

To find where more tests would cover the most code, pass `size_by="missed"`. Area and count labels then show missed statements. Fully covered files have zero area but still contribute to directory coverage. Unmeasured files also have zero area. With a coverage.py report, the subtitle shows package coverage, missed counts and how many files lack data, even when zoomed in. Pass `title={"subtitle": ...}` to replace it.

For branch coverage, add `--cov-branch` to the pytest command and pass `coverage_metric="branches"`. This switches colors, totals and missed counts to branches. In comparisons, both reports must include branch counts. Size and summary always use the current report, while colors compare only shared files.

Coverage treemaps show percentages and source line counts below module names wherever they fit. Both `metric_labels` and `value_labels` default to `"auto"` with coverage and `"never"` without it. Set either to `"always"` to shrink labels to fit, or pass a positive integer to limit the detail to that many levels from the original root. For example, `metric_labels="never", value_labels=2` hides percentages and shows line counts through level 2. Zoom in to read details that cannot fit at the minimum font size.

Statement coverage runs from red (0%) through yellow (50%) to green (100%) on both charts. Pass `color_scale="interpolateViridis"` to choose another palette. Gray means no score, including files with zero executable statements.

Directories and “Other” divide the sum of covered statements or branches by the corresponding total. Diagonal lines flag groups with missing files. Hover to see how many files contributed, or click a directory to zoom in. If you only have per-file percentages, pass a mapping such as `coverage={"core.py": 87.5}`. This colors individual files only.

Use the source revision that produced the current report. Coverage.py JSON has no commit identifier, so matching paths alone cannot detect a stale report. Relative paths start at the JSON file's directory, the working directory for a loaded report, or the package directory for a percentage mapping. Set `coverage_root` to override that base for both reports. For absolute paths from CI, pass `coverage_path_map={"/home/runner/work/project": ".", "D:/build/project": "."}`. The longest matching directory prefix wins. Duplicate JSON keys and paths resolving to the same file within one report raise an error.

### Compare two runs

Use `mv.pkg_hierarchy("my_pkg", coverage="current.json", coverage_baseline="base.json")` to see which modules gained or lost coverage. Red means a decrease, green an increase and yellow no change. A move from 70% to 80% is **+10 percentage points**. The scale centers on zero. Set `color_scale={"value_range": [-10, 10]}` for a fixed range across comparisons.

The chart uses the current source tree for area and matches files by path. It excludes files without a measurable score in both runs from both comparison totals. For each directory or “Other” group it subtracts the baseline coverage from the current coverage, weighting each run by its own counts. If either input supplies only percentages, changes appear on individual files only. Hover or focus a group to inspect the counts.

## Export

Widgets export without a notebook frontend, e.g. in scripts, CI and agent workflows:

```py
widget = mv.periodic_table(heatmap_values={"Fe": 42, "O": 100, "Li": 15})
widget.to_html("ptable.html")  # standalone interactive page
other = mv.periodic_table(heatmap_values={"Fe": 12, "O": 80, "Li": 50})
grid = mv.widget_grid({"Before": widget, "After": other}, n_cols=2)
grid.to_html("comparison.html", inline=True)  # one offline bundle for both panels
grid.to_img("comparison.pdf", width=900, height=400)  # both panels in one figure
widget.to_img("ptable.png")  # PNG, JPEG, SVG or PDF via headless Chromium
mv.export_widgets(
    {"ptable": widget}, "figures/", fmt="png"
)  # many widgets, one browser
```

A grid cell can hold another grid, and `n_cols` also takes relative column widths: `mv.widget_grid([tall, mv.widget_grid([top, bottom], n_cols=1)], n_cols=[5, 4])` puts one tall plot beside two stacked ones. `shared_legend=True` draws one legend below the grid in place of each plot's own, and `letters=True` marks the panels (a), (b), (c). An axis with `"tick_label": {"hidden": True}` keeps its tick marks and gives the labels' room to the plot, for panels sharing an axis. Image exports draw text in your own font files with `fonts={"Inter": "Inter.woff2"}` and `css="font-family: Inter"`.

3D widgets take their camera from Python and film it. `to_frames` and `to_video` mount the widget once and step its camera, so a frame costs a fraction of a `to_img` call, and they capture only the scene. `to_video` needs FFmpeg on the `PATH`.

```py
view = dict(camera_direction=[0.3, 0.4, 1], camera_up=[0, 1, 0], show_legend=False)
structure = mv.structure(mv.data.fe3co4_disordered, **view)
structure.to_img("still.png", width=1920, height=1080, dpi=72)
# one turn about +y from that view, 90 frames that loop without a repeated one
structure.to_video("turntable.mp4", duration=3, fps=30)
# half a turn about +z, the camera moved so the scene reaches 80% of the way to the edges
half_turn = {"preset": "turntable", "turns": 0.5, "up": [0, 0, 1]}
frames = structure.to_frames(
    "frames/", duration=3, camera=half_turn, fit=0.8, fmt="png"
)
# each frame's camera places points of the scene in it, e.g. to label an atom
first_atom = mv.data.fe3co4_disordered["sites"][0]["xyz"]
pixels, px_per_angstrom = frames[0].camera.project(first_atom)
```

`to_html` automatically compresses large widget data when it reduces the page size. Inline pages and pages with compressed data (including those using `esm_url`) require a browser with `DecompressionStream` (gzip).

### Share isosurfaces and slices offline

`StructureWidget.to_html(snapshot=...)` replaces the exported grids only. The widget supplies the structure and initial settings. For slice or split mode, include a plane for the active field (the first field by default). This example saves the central (001) plane of a finite field.

```py
import numpy as np
from matterviz.interop import make_structure
from matterviz.widgets import StructureWidget

cell = np.eye(3) * 4
structure = make_structure(cell, ["Si"], [[0.5, 0.5, 0.5]])
field = dict(
    id="density",
    dims=[64] * 3,
    lattice=cell,
    origin=[0, 0, 0],
    periodic=False,
    units=None,
    data_range=dict(min=0, max=1, abs_max=1, mean=0.5),
)
plane = dict(
    volume_id="density",
    plane=dict(point=[0, 0, 2], normal=[0, 0, 1]),
    resolution=[32, 32],
    data=np.linspace(0, 1, 1024).reshape(32, 32),
)
widget = StructureWidget(
    structure, display_mode="split", slice_settings={"resolution": 32}
)
widget.to_html(
    "slice.html", inline=True, snapshot={"volumes": [field], "slices": [plane]}
)
```

For a surface, pass `surfaces` with the fields in the TypeScript example, using NumPy arrays for xyz positions, normals, triangle indices and optional per-vertex color values. Use `window=None` for an uncropped finite field.

Set one `isosurface_settings.layers` entry per saved level with its `color_volume_id`. Hide extras with `visible=False` and switch them with **Show surface**. This works even for levels between slider steps. Snapshots use the original cell and skip symmetry analysis so interaction stays offline. Use `esm_url` instead of `inline=True` to share a hosted bundle across pages.

Save the request fields with their replies. Keep one entry per signed level and one per plane and resolution. A new palette or color range reuses the saved values. Missing queries report an error. For small grids, saving many meshes can cost more than sharing the grids.

A TypeScript host builds the same snapshot from the requests it answers:

```ts
import { create_snapshot_provider, type VolumeSnapshot } from 'matterviz'

// Inside the host, after answering a geometry request with a separate ESP field
const { signal, color_volume_id, ...level } = request
const { positions, normals, indices, lobes } = mesh
const snapshot: VolumeSnapshot = {
  volumes: volumetric_data, // RemoteVolume metadata only
  surfaces: [{ ...level, positions, normals, indices, lobes, colors: { esp: samples } }],
}
const volume_provider = create_snapshot_provider(snapshot)
// <Structure {structure} {volumetric_data} {volume_provider} {isosurface_settings} analyze_symmetry={false} />
```

Save the resolved `window` (including `frame` for skew supercells) and `interpolation`. For slices, save `{ volume_id, plane, resolution, data }` from the request and its row-major Float32 reply. A request hits a saved level within 1e-6 relative and a saved point, unit normal and optional up vector within 1e-9 (relative for coordinates above 1), so NumPy can recompute them. The resolution must match exactly. Buffers are borrowed and must stay immutable.

## Links

- [Notebook guide](https://matterviz.org/guides/notebooks) and live demos of every component at [matterviz.org](https://matterviz.org)
- Examples: [tour of the package](https://github.com/janosh/matterviz/blob/main/extensions/python/examples/demo.py) as a script of `# %%` cells for VS Code's interactive window, Jupyter (via jupytext) or `uv run`, and [marimo controls driving a widget](https://github.com/janosh/matterviz/blob/main/extensions/python/examples/marimo_demo.py)
- [All public functions](https://github.com/janosh/matterviz/blob/main/extensions/python/matterviz/__init__.py) and the [changelog](https://github.com/janosh/matterviz/blob/main/extensions/python/changelog.md)
- [Papers](https://matterviz.org/papers) that used pymatviz or MatterViz for figures
- Same viewers for files: [VS Code extension](https://marketplace.visualstudio.com/items?itemName=janosh.matterviz) and [JupyterLab extension](https://pypi.org/project/matterviz-jupyterlab)
- [Issues](https://github.com/janosh/matterviz/issues)

## Development

Tests run against a local MatterViz build: run `vp run build:anywidget` in the repo root, then `uv run --no-project pytest` in `extensions/python`. Widget traits are generated from MatterViz's widget model schema: regenerate them with `uv run --no-project matterviz/widgets/_generate.py` after changing component props. A component gets a widget with a line in `src/elements/components.ts`, a spec naming its props in `extensions/anywidget/anywidget.ts` and an export in `matterviz/widgets/__init__.py` and `matterviz/__init__.py`.

## How to cite

Use [`citation.cff`](https://github.com/janosh/matterviz/blob/main/citation.cff) or cite the [Zenodo record](https://doi.org/10.5281/zenodo.17094509).
