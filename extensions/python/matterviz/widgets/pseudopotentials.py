"""Pseudopotential widget for Jupyter notebooks."""

from __future__ import annotations

import gzip
import os
from typing import Any

import traitlets as tl

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._traits import normalized_trait


def _pseudopotential_files(files: Any) -> list[dict[str, str]]:
    """``{"filename", "text"}`` of each path, or of each such dict as given."""

    def read(file: Any) -> dict[str, str]:
        if isinstance(file, dict) and file.keys() == {"filename", "text"}:
            return file
        if not isinstance(file, (str, os.PathLike)):
            raise TypeError(
                "pseudopotential files must be paths or dicts of filename and text, "
                f"got {type(file).__name__}"
            )
        path = os.fspath(file)
        is_gzip = path.lower().endswith(".gz")
        open_text = gzip.open if is_gzip else open
        with open_text(path, "rt", encoding="utf-8", errors="replace") as handle:
            text = handle.read()
        name = os.path.basename(path)
        return {"filename": name[:-3] if is_gzip else name, "text": text}

    single = isinstance(files, (str, os.PathLike, dict))
    return [read(file) for file in ([files] if single else files)]


class PseudopotentialsWidget(schema.PseudopotentialsWidget):
    """MatterViz widget to compare pseudopotentials: an orbital or projector of each
    in 3D at one isovalue, above a plot of their radial functions, local potentials,
    densities or cutoff convergence.

    ``files`` is one or several paths of UPF (Quantum ESPRESSO) or POTCAR (VASP)
    files, gzipped or not, or dicts of ``filename`` and ``text``. A POTCAR of a
    compound shows each of its elements. Settings changed in the widget sync back.

    A saved notebook contains the files. VASP's license does not allow sharing
    POTCARs, so clear such outputs before passing a notebook on.

    Examples:
        ``mv.pseudopotentials(["Fe_std.upf", "potpaw_PBE.64/Fe/POTCAR"])`` compares
        two iron potentials, ``view="cutoff"`` their convergence.
    """

    files = normalized_trait(_pseudopotential_files, tl.List())

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """Without ``css`` it is as tall as its content, also in exported images."""
        kwargs.setdefault("css", "height: auto")
        super().__init__(*args, **kwargs)
