"""Tests that the readme's source links stay valid."""

from __future__ import annotations

import importlib
import inspect
import os
import re

import matterviz as mv
from matterviz.utils import ROOT


def test_readme_function_names() -> None:
    """Functions and paths linked in the readme exist."""
    with open(f"{ROOT}/readme.md", encoding="utf-8") as file:
        readme = file.read()
    links = re.findall(r"\[`([a-z_]+)`\]\((matterviz/[\w/]+\.py)\)", readme)
    file_to_funcs: dict[str, set[str]] = {}
    for func_name, file_path in links:
        file_to_funcs.setdefault(file_path, set()).add(func_name)
    assert len(file_to_funcs) > 15, f"too few readme source links: {file_to_funcs}"
    for file_path, func_names in file_to_funcs.items():
        assert os.path.isfile(f"{ROOT}/{file_path}"), file_path
        module = importlib.import_module(
            file_path.removesuffix(".py").replace("/", ".")
        )
        # widget modules define a class whose mv function shares the link's name
        defined = {
            name
            for name, obj in [*inspect.getmembers(module), *vars(mv).items()]
            if (inspect.isfunction(obj) or inspect.isclass(obj))
            and getattr(obj, "__module__", None) == module.__name__
        }
        assert not func_names - defined, f"{file_path} lacks {func_names - defined}"
    for path in re.findall(r"\]\(((?:matterviz|examples)/[^)#\s]+)", readme):
        assert os.path.isfile(f"{ROOT}/{path}"), path
