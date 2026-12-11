"""Tests that the readme's links survive PyPI, which renders it outside the repo."""

from __future__ import annotations

import os
import re

from tests.conftest import ROOT


REPO_ROOT = os.path.dirname(os.path.dirname(ROOT))
BLOB_URL = "https://github.com/janosh/matterviz/blob/main/"


def test_readme_links() -> None:
    """Every readme link is absolute and every repo file link names an existing file."""
    with open(f"{ROOT}/readme.md", encoding="utf-8") as file:
        readme = file.read()
    targets = re.findall(r"\]\(([^)\s]+)", readme)
    assert [url for url in targets if not url.startswith("https://")] == []
    repo_paths = [url.removeprefix(BLOB_URL) for url in targets if BLOB_URL in url]
    assert len(repo_paths) > 5, f"too few repo file links: {repo_paths}"
    missing = [path for path in repo_paths if not os.path.isfile(f"{REPO_ROOT}/{path}")]
    assert missing == []
