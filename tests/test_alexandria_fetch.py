import gzip
import json
import os
from unittest.mock import patch

import pytest


def test_retry_interrupted_system(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A failed write leaves a system eligible for a complete retry."""
    monkeypatch.syspath_prepend(f"{os.path.dirname(__file__)}/../src/scripts")
    import fetch_alexandria_ternaries as alexandria

    with patch.object(alexandria, "fetch_subsystem", return_value=[]) as fetch:
        with (
            patch.object(json, "dump", side_effect=OSError("write failed")),
            pytest.raises(OSError, match="write failed"),
        ):
            alexandria.fetch_system("Li-O", str(tmp_path), 0.3)
        assert not list(tmp_path.iterdir())
        alexandria.fetch_system("Li-O", str(tmp_path), 0.3)
        alexandria.fetch_system("Li-O", str(tmp_path), 0.3)
        assert fetch.call_count == 2
    with gzip.open(tmp_path / "Li-O.json.gz", "rt") as file:
        assert json.load(file) == []
