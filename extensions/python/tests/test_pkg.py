"""Tests for package-level imports and re-exports."""

from __future__ import annotations

import os
import subprocess
import sys
from glob import glob
from types import ModuleType

import matterviz as mv


def test_all_modules_reexported() -> None:
    """Importing the package explicitly re-exports its public top-level modules."""
    # Test a fresh package namespace without leaking it into subsequent tests.
    original_module = sys.modules.pop("matterviz")
    try:
        import matterviz

        module_names = {
            os.path.basename(file).removesuffix(".py")
            for file in glob(f"{mv.utils.PKG_DIR}/[!_]*.py")
        }
        assert {"interop", "formula", "utils"} <= module_names  # PKG_DIR is the package
        for module_name in module_names:
            attr = getattr(matterviz, module_name, None)
            # a module's name may only be taken by that module's own plot function
            # (mv.histogram), never by another object hiding it (e.g. a widget class)
            if callable(attr) and attr.__module__ == f"matterviz.{module_name}":
                continue
            assert isinstance(attr, ModuleType), (
                f"{module_name} is not a module exported in matterviz/__init__.py, "
                f"got {attr!r}"
            )
    finally:
        sys.modules["matterviz"] = original_module


HEAVY_MODULES = (
    "scipy.stats",
    "scipy.spatial",
    "matplotlib",
    "sklearn",
    "pymatgen.phonon",
    "pymatgen.electronic_structure",
    "pymatgen.analysis.local_env",
    "pymatgen.symmetry.analyzer",
    "pymatgen.analysis.diffraction.xrd",
)


def test_import_skips_heavy_modules() -> None:
    """Importing matterviz skips heavy optional dependencies to stay fast."""
    loaded = f"sorted(set({HEAVY_MODULES!r}) & sys.modules.keys())"
    code = f"import sys, matterviz; print({loaded})"
    result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
        [sys.executable, "-c", code], capture_output=True, text=True, check=True
    )
    assert result.stdout.strip() == "[]", "heavy modules loaded on import"
