"""marimo controls driving a matterviz widget: `mo.ui` elements rerun the cell that
sets the viewer's traits. demo.py tours the widgets themselves.

Open with `marimo edit marimo_demo.py`, or run all cells with `uv run marimo_demo.py`.
"""

# marimo generates cells as `def _(...):` with injected args and `_`-prefixed cell-local
# names, which these rules can't tell apart from real code:
# ruff: file-ignore[unannotated-parameter, missing-return-annotation-for-private-function]
# ruff: file-ignore[non-lowercase-parameter-name, used-dummy-variable]
# /// script
# requires-python = ">=3.12"
# dependencies = ["marimo", "matterviz>=0.11", "pymatgen"]
# ///

import marimo


__generated_with = "0.26.1"
app = marimo.App()


@app.cell
def _():
    import marimo as mo
    from pymatgen.core import Lattice, Structure

    import matterviz as mv

    return Lattice, Structure, mo, mv


@app.cell
def _(Lattice, Structure, mo, mv):
    perovskite = Structure.from_spacegroup(
        "Pm-3m",
        Lattice.cubic(3.905),
        ["Sr", "Ti", "O"],
        [[0, 0, 0], [0.5, 0.5, 0.5], [0.5, 0.5, 0]],
    )
    host_site = mo.ui.dropdown(
        {site.species_string: idx for idx, site in enumerate(perovskite[:3])},
        value="Sr",
        label="replace one",
    )
    dopant = mo.ui.dropdown(["La", "Ba", "Nb", "Fe", "N"], value="La", label="with")
    supercell_size = mo.ui.slider(1, 3, value=2, label="supercell n")
    # one viewer the controls update in place, shown by a cell of its own: a widget
    # made per rerun replaces the whole viewer, which blanks for a moment each time
    viewer = mv.structure(css="height: 400px;")
    return dopant, host_site, perovskite, supercell_size, viewer


@app.cell
def _(dopant, host_site, mo, perovskite, supercell_size, viewer):
    _doped = perovskite * supercell_size.value
    # a supercell lists each host site's copies together, n^3 per site
    _defect_idx = host_site.value * supercell_size.value**3
    _doped.replace(_defect_idx, dopant.value)
    # one sync for both traits, so the highlight never indexes the previous structure
    with viewer.hold_trait_notifications():
        viewer.structure = _doped
        viewer.highlighted_sites = [_defect_idx]
    mo.vstack(
        [
            mo.hstack([host_site, dopant, supercell_size], justify="start"),
            mo.md(f"**{_doped.formula}**, {len(_doped)} atoms"),
        ]
    )


@app.cell
def _(viewer):
    viewer


@app.cell
def _(perovskite):
    # as in Jupyter, importing matterviz makes pymatgen, ASE and phonopy objects that
    # end a cell display as widgets
    perovskite.composition


if __name__ == "__main__":
    app.run()
