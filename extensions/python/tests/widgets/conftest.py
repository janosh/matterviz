"""Shared pytest configuration and fixtures for widget tests."""

import os
from typing import Any

import numpy as np
import pytest

from matterviz.widgets.base import MatterVizWidget
from tests.conftest import cubic_structure


SI_STRUCT = cubic_structure(3, ["Si"], [0, 0, 0])


@pytest.fixture(scope="session", autouse=True)
def ensure_widget_assets() -> None:
    """Stop the run unless a local bundle build exists, then warm its text cache."""
    bundle = f"{os.environ['MATTERVIZ_ANYWIDGET_DIR']}/matterviz.js"
    if not os.path.isfile(bundle):
        pytest.exit(
            f"Widget tests load the bundle built from this checkout, but {bundle} "
            "is no file: run `pnpm build:anywidget` in the repo root (or point "
            "MATTERVIZ_ANYWIDGET_DIR at a local build dir)",
            returncode=1,
        )
    MatterVizWidget()._resolve_esm()


def decode_envelope(payload: dict[str, Any]) -> dict[str, np.ndarray]:
    """Reference matterviz-binary-v1 decoder: {name: array} from wire bytes."""
    assert payload["format"] == "matterviz-binary-v1"
    return {
        name: np.frombuffer(
            spec["data"], dtype=np.dtype(spec["dtype"]).newbyteorder("<")
        ).reshape(spec["shape"])
        for name, spec in payload["arrays"].items()
    }
