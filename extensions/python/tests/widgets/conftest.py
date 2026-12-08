"""Shared pytest configuration and fixtures for widget tests."""

from typing import Any

import numpy as np
import pytest

from matterviz.widgets.base import MatterVizWidget
from tests.conftest import cubic_structure


SI_STRUCT = cubic_structure(3, ["Si"], [0, 0, 0])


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
