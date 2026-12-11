"""Tests that the example scripts run against the current API."""

from __future__ import annotations

import os
import runpy
from glob import glob
from typing import TYPE_CHECKING

import pytest

from tests.conftest import ROOT


if TYPE_CHECKING:
    from pathlib import Path


EXAMPLES = sorted(glob(f"{ROOT}/examples/*.py"))
assert EXAMPLES, f"no example scripts in {ROOT}/examples"


@pytest.mark.parametrize("path", EXAMPLES, ids=os.path.basename)
def test_example_runs(
    path: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each example runs top to bottom as a script (a marimo app runs all its cells)."""
    monkeypatch.chdir(tmp_path)  # examples write their exports to the working dir
    runpy.run_path(path, run_name="__main__")
