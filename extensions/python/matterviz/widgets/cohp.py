"""LOBSTER crystal orbital Hamilton population (COHP/COOP/COBI) widget."""

from __future__ import annotations

import bz2
import gzip
import lzma
import os
import re
from typing import Any

from matterviz.widgets._schema_traits import CohpTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget


# LOBSTER output the frontend reads: COHPCAR/COOPCAR/COBICAR.lobster, their I*LIST,
# DOSCAR.lobster and the POSCAR LOBSTER ran on
_LOBSTER_FILE = re.compile(
    r"^(I?CO(HP|OP|BI)(CAR|LIST)\.lobster|DOSCAR\.lobster|POSCAR)(\.(gz|bz2|xz))?$",
    re.IGNORECASE,
)
_OPENERS = {".gz": gzip.open, ".bz2": bz2.open, ".xz": lzma.open}


def _lobster_files(value: Any) -> dict[str, str] | None:
    """``{file name: text}`` of LOBSTER output: a run directory (its files matching
    ``_LOBSTER_FILE``), one or more file paths (compressed ones decompressed, their
    names without the suffix), or such a dict as given.
    """
    if value is None or isinstance(value, dict):
        return value
    if isinstance(value, str | os.PathLike):
        path = os.fspath(value)
        value = [path]
        if os.path.isdir(path):
            names = sorted(filter(_LOBSTER_FILE.match, os.listdir(path)))
            if not names:
                raise FileNotFoundError(f"no LOBSTER output in {path}")
            value = [f"{path}/{name}" for name in names]
    files: dict[str, str] = {}
    for file_path in map(os.fspath, value):
        name, ext = os.path.splitext(os.path.basename(file_path))
        opener = _OPENERS.get(ext.lower())
        with (opener or open)(file_path, mode="rt", encoding="utf-8") as file:
            files[name if opener else name + ext] = file.read()
    return files


class CohpWidget(CohpTraits, MatterVizWidget):
    """MatterViz widget for LOBSTER bonding analysis: COHP, COOP or COBI curves per
    atom pair (and orbital pair), with DOSCAR.lobster's total DOS beside them.

    ``lobster_files`` takes a LOBSTER run directory, file paths (``.gz``, ``.bz2``
    and ``.xz`` decompressed) or a ``{file name: text}`` dict; the frontend parses
    COHPCAR/COOPCAR/COBICAR.lobster, their ICOHPLIST etc., DOSCAR.lobster and the
    POSCAR. ``kind`` picks ``"COHP"``, ``"COOP"`` or ``"COBI"`` (default: the
    first of these present), ``bonds`` the pair labels to draw (default all).
    ``spin_mode``, ``show_integrated``, ``shift_to_fermi`` and ``show_average``
    changed in the widget sync back.

    Examples:
        From a LOBSTER run directory:
        >>> import matterviz as mv
        >>> widget = mv.cohp("path/to/lobster_run")  # doctest: +SKIP

        COOP of selected pairs, the strongest highlighted, with integrated curves:
        >>> widget = mv.cohp(
        ...     "path/to/lobster_run",
        ...     kind="COOP",
        ...     bonds=["1", "2"],
        ...     highlighted_bonds=["1"],
        ...     show_integrated=True,
        ... )  # doctest: +SKIP
    """

    lobster_files = normalized_trait(_lobster_files)

    _positional_traits = ("lobster_files",)
