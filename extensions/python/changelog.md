# Changelog

## 0.11.0

First release of the `matterviz` Python package (`pip install matterviz`, `import matterviz as mv`), the successor of [pymatviz](https://github.com/janosh/pymatviz). It lives in the [MatterViz](https://github.com/janosh/matterviz) repo under `extensions/python` and is versioned with the `matterviz` and `matterviz-anywidget` npm packages.

- Every plot is a MatterViz [anywidget](https://anywidget.dev) that renders in Jupyter, marimo and VS Code and exports with `widget.to_html()` and `widget.to_img()` (PNG, SVG, PDF with the `export` extra) or `mv.export_widgets()` for many at once.
- One implementation per algorithm, in MatterViz's TypeScript: XRD patterns, RDFs, coordination numbers, space groups, convex hulls, kernel densities, parity fits, histogram bins, DOS projections and hierarchy pruning are computed in the browser from the data the widgets sync. Python adapts inputs (pymatgen, ASE and phonopy objects, pandas), reduces tabular data and exports.
- Core dependencies are `anywidget`, `numpy` and `pandas`. pymatgen, ASE and phonopy objects are recognized without importing them.
- One function per MatterViz component, named after it in snake_case (`mv.structure`, `mv.trajectory`, `mv.periodic_table`, `mv.scatter_plot`, `mv.dos`, `mv.xrd`, `mv.convex_hull`, `mv.sunburst`, ...). These are the widget classes themselves (`matterviz.widgets`), generated from the bundle's prop schema, so a new MatterViz component needs no hand-written Python.
- Functions that reduce or pair data before plotting: `mv.count_elements`, `mv.elements_hist`, `mv.histogram`, `mv.density_scatter`, `mv.rainclouds`, `mv.sankey`, `mv.confusion_matrix`, `mv.roc_curve`, `mv.precision_recall_curve`, `mv.qq_gaussian`, `mv.error_decay_with_uncert`, `mv.chem_sys_hierarchy`, `mv.chem_env_hierarchy`, `mv.coordination_bar_plot`.
- `mv.utils.element_data` is MatterViz's element table as a DataFrame (118 elements, 47 properties, indexed by symbol).
- `mv.link_selection` links selections between widgets, `mv.widget_grid` lays them out and `mv.notebook_mode` displays pymatgen, ASE and phonopy objects as widgets (on by default in notebooks).

### Migrating from pymatviz

- plotly, kaleido, scikit-learn and scipy are no longer dependencies and no function returns a plotly figure. Options are the component's own props (`x_axis={"label": ...}`, `y_axis={"scale_type": "log"}`, `color_scale={"type": "log"}`), unknown ones raise `TypeError`, and NaN or infinite input raises `ValueError` instead of being dropped.
- Tabular input is arrays or pandas Series (named by `Series.name`, paired by index label, which they must share) or dicts of them. The statistical functions' `df=` plus column names is gone: `mv.density_scatter(df["x"], df["y"])`. `mv.scatter_plot(df, x=..., y=...)` still reads columns.
- There is no structure class in Python: structures are pymatgen, ASE or phonopy objects or pymatgen-layout dicts (`matterviz.interop.structure_dict`, `make_structure`), compositions are formula strings or `{element: amount}` dicts.
- Periodic table: `ptable_heatmap(formulas)` → `mv.periodic_table(mv.count_elements(formulas))`; `ptable_heatmap_splits(data)` → `mv.periodic_table(data)`; `ptable_hists`/`ptable_scatter` → `mv.periodic_table(tile_plots={element: {"values": ...}}, tile_plot_config={...})`. `df_ptable` → `mv.utils.element_data` with MatterViz's column names.
- `count_elements(compositions, count_mode)` only counts and returns the occurring elements; `elements_hist(counts)` takes its result.
- `structure_3d`/`structure_2d` → `mv.structure`; `brillouin_zone_3d` → `mv.brillouin_zone`; `full_rdf`/`element_pair_rdfs` → `mv.rdf_plot`; `coordination_hist` → `mv.coordination_bar_plot`; `coordination_vs_cutoff_line` → `mv.coordination_cutoff_plot`.
- `xrd_pattern`/`xrd_plot` → `mv.xrd(patterns)` or `mv.xrd(structures=...)`; `phonon_bands`/`phonon_dos`/`phonon_bands_and_dos` → `mv.band_structure`, `mv.dos(dos, project="element" | "site")`, `mv.bands_and_dos`; `PhononDBDoc` is gone (pass the pymatgen-layout dicts).
- `spacegroup_bar`/`spacegroup_sunburst` → `mv.spacegroup_bar_plot`, `mv.spacegroup_sunburst` (numbers, symbols, `{spacegroup: count}` or structures); `chem_sys_sunburst`/`chem_sys_treemap` → `mv.chem_sys_hierarchy(data, kind=...)`; `chem_env_sunburst`/`chem_env_treemap` → `mv.chem_env_hierarchy`. Limit children per level with `max_children=[n_level_1, n_level_2]`; the "Other" bucket opens on click.
- `cluster_compositions` and its featurizers and projections are gone: project with your own tools, then `mv.scatter_plot(df, x=..., y=..., color=...)` (`color` makes a series per distinct value of a column; color points on a scale with a series' `color_values`) or `mv.scatter_plot_3d` (series dicts).
- `density_hexbin` → `mv.binned_scatter_plot([{"x": x, "y": y}], parity={})`; `binned_histogram` → `mv.histogram`; `add_identity_line`, `add_best_fit_line`, `annotate_metrics` → `parity={...}` on the scatter widgets; `add_ecdf_line` → `marginals={"top": "cdf"}`.
- `rainclouds(bw=)` → `bandwidth=`; `sankey(labels_with_counts=)` → `label_text="label+value" | "label+percent"`; `sankey_flow_data` → `mv.sankey(...).data`.
- `confusion_matrix(y_true, y_pred)` or `confusion_matrix(counts_df)` with `normalize="all" | "true" | "pred"`; `roc_curve` and `precision_recall_curve` match scikit-learn's curves and show AUC and average precision.
- `ChemPotDiagramWidget(width=, height=)` → `style="width: 600px; height: 500px"`, like every widget.
- Removed without replacement: `py_pkg_treemap`, the `Key` enum and `keys.yml`, `pymatviz.enums`, `pymatviz.colors`, `si_fmt`, `html_tag`, `formula_html`, `matminer_featurize`, the dataset download helpers.
- Bundle: widgets load the `matterviz-anywidget` release matching the package version from jsDelivr. Set `MATTERVIZ_ANYWIDGET_DIR` to a local `build/` directory or a URL serving one to use another bundle.
