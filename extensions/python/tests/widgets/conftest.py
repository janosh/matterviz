"""Shared pytest configuration and fixtures for widget tests."""

import os
from typing import Any

import numpy as np
import pytest

from matterviz.widgets.base import MatterVizWidget
from tests.conftest import cubic_structure


SI_STRUCT = cubic_structure(3, ["Si"], [0, 0, 0])
# features newer than the matterviz-anywidget 0.10.0 release: xfail against a release
# bundle, but must pass against the local build CI tests (MATTERVIZ_ANYWIDGET_DIR)
NEEDS_LOCAL_BUNDLE = pytest.mark.xfail(
    not os.environ.get("MATTERVIZ_ANYWIDGET_DIR"),
    reason="needs matterviz-anywidget > 0.10.0",
    strict=False,
)


@pytest.fixture(scope="session", autouse=True)
def ensure_widget_assets() -> None:
    """Warm the widget asset cache once so per-widget construction is fast."""
    MatterVizWidget()._resolve_assets()


def decode_envelope(payload: dict[str, Any]) -> dict[str, np.ndarray]:
    """Reference matterviz-binary-v1 decoder: {name: array} from wire bytes."""
    assert payload["format"] == "matterviz-binary-v1"
    return {
        name: np.frombuffer(
            spec["data"], dtype=np.dtype(spec["dtype"]).newbyteorder("<")
        ).reshape(spec["shape"])
        for name, spec in payload["arrays"].items()
    }
