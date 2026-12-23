"""Tests that the readme's links survive PyPI, which renders it outside the repo, and
that its Python code runs.
"""

from __future__ import annotations

import json
import os
import re
import shutil
from typing import TYPE_CHECKING, Any

import pytest

from matterviz.widgets.base import MatterVizWidget
from tests.conftest import ROOT, undrawn


if TYPE_CHECKING:
    from pathlib import Path


REPO_ROOT = os.path.dirname(os.path.dirname(ROOT))
BLOB_URL = "https://github.com/janosh/matterviz/blob/main/"
with open(f"{ROOT}/readme.md", encoding="utf-8") as readme_file:
    README = readme_file.read()
# fenced code blocks as (language, code)
CODE_BLOCKS: list[tuple[str, str]] = re.findall(
    r"^```(\w*)\n(.*?)^```$", README, flags=re.MULTILINE | re.DOTALL
)
PYTHON = ("py", "python")
assert len(CODE_BLOCKS) == README.count("```") / 2, "unparsed code fence in the readme"
assert any(lang in PYTHON for lang, _ in CODE_BLOCKS), "no Python block in the readme"


def test_readme_links() -> None:
    """Every readme link is absolute and every repo file link names an existing file."""
    targets = re.findall(r"\]\(([^)\s]+)", README)
    assert [url for url in targets if not url.startswith("https://")] == []
    repo_paths = [url.removeprefix(BLOB_URL) for url in targets if BLOB_URL in url]
    assert len(repo_paths) > 5, f"too few repo file links: {repo_paths}"
    missing = [path for path in repo_paths if not os.path.isfile(f"{REPO_ROOT}/{path}")]
    assert missing == []


@pytest.mark.parametrize(
    "block_idx",
    range(len(CODE_BLOCKS)),
    ids=[
        f"block {idx} ({lang or 'no language'})"
        for idx, (lang, _) in enumerate(CODE_BLOCKS)
    ],
)
def test_readme_code_block_runs_and_draws(
    block_idx: int,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    created_widgets: list[MatterVizWidget],
) -> None:
    """Each Python block runs after the Python blocks above it, as a reader pasting
    them into one session would, and every widget it creates draws in a browser.
    """
    lang, code = CODE_BLOCKS[block_idx]
    if lang not in PYTHON:
        first_line = code.strip().splitlines()[0]
        pytest.skip(f"a {lang or 'plain text'} block, not Python: {first_line!r}")
    monkeypatch.chdir(tmp_path)  # the export block writes files to the working dir
    # Supply the package and pytest-cov report assumed by the coverage example.
    (tmp_path / "my_pkg").mkdir()
    (tmp_path / "my_pkg/core.py").write_text("value = 1\n")
    summary = {"covered_lines": 1, "num_statements": 1}
    report = {"files": {"my_pkg/core.py": {"summary": summary}}}
    (tmp_path / "coverage.json").write_text(json.dumps(report))
    # Films run 2 frames each. Without FFmpeg, a stand-in writes the frames it is
    # piped to the output path (its last argument, a file: URL), so to_video runs to
    # the end.
    real_film = MatterVizWidget._film

    def short_film(self: MatterVizWidget, on_frame: Any, **kwargs: Any) -> None:
        """Film 2 frames of the requested length."""
        real_film(self, on_frame, **kwargs | {"fps": 2 / kwargs["duration"]})

    monkeypatch.setattr(MatterVizWidget, "_film", short_film)
    if shutil.which("ffmpeg") is None:
        (tmp_path / "bin").mkdir()
        (tmp_path / "bin/ffmpeg").write_text(
            '#!/bin/sh\nfor last; do :; done\ncat > "${last#file:}"\n'
        )
        (tmp_path / "bin/ffmpeg").chmod(0o755)
        monkeypatch.setenv("PATH", f"{tmp_path}/bin{os.pathsep}{os.environ['PATH']}")
    namespace: dict[str, Any] = {}
    for earlier_lang, earlier_code in CODE_BLOCKS[:block_idx]:
        if earlier_lang in PYTHON:
            exec(earlier_code, namespace)  # ruff: ignore[exec]
    created_widgets.clear()  # the blocks above draw in their own test
    exec(code, namespace)  # ruff: ignore[exec]
    assert undrawn(created_widgets) == {}
