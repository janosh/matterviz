"""Shared pytest configuration and fixtures for widget tests."""

import base64
import gzip
import os
import re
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
            "is no file: run `vp run build:anywidget` in the repo root (or point "
            "MATTERVIZ_ANYWIDGET_DIR at a local build dir)",
            returncode=1,
        )
    MatterVizWidget()._resolve_esm()


@pytest.fixture
def volume_snapshot() -> dict[str, Any]:
    """A density triangle colored by a second field and a central (001) plane."""
    volume = dict(
        id="chg",
        dims=[32, 32, 32],
        lattice=np.eye(3) * 4,
        origin=[0, 0, 0],
        periodic=False,
        units=None,
        data_range=dict(min=0, max=1, abs_max=1, mean=0.5),
    )
    surface = dict(
        volume_id="chg",
        isovalue=0.5,
        interpolation="linear",
        window=None,
        positions=[[0, 0, 2], [4, 0, 2], [0, 4, 2]],
        normals=[[0, 0, 1]] * 3,
        indices=[0, 1, 2],
        colors={"esp": np.array([0, 0.5, 1])},
    )
    plane = dict(
        volume_id="chg",
        plane=dict(point=[0, 0, 2], normal=[0, 0, 1]),
        resolution=[32, 32],
        data=np.linspace(0, 1, 1024).reshape(32, 32),
    )
    return dict(
        volumes=[volume, {**volume, "id": "esp"}], surfaces=[surface], slices=[plane]
    )


def decode_gzip_script(script: str, *, parallel: bool = False) -> bytes:
    """Reassemble the original bytes from the exported gzip streams in order."""
    chunks = re.findall(r'"(H4sI[A-Za-z0-9+/=]+)"', script)
    assert 1 <= len(chunks) <= 8
    assert (len(chunks) > 1) == parallel
    return b"".join(gzip.decompress(base64.b64decode(chunk)) for chunk in chunks)


def decode_envelope(payload: dict[str, Any]) -> dict[str, np.ndarray]:
    """Reference matterviz-binary-v1 decoder: {name: array} from wire bytes."""
    assert payload["format"] == "matterviz-binary-v1"
    return {
        name: np.frombuffer(
            spec["data"], dtype=np.dtype(spec["dtype"]).newbyteorder("<")
        ).reshape(spec["shape"])
        for name, spec in payload["arrays"].items()
    }
