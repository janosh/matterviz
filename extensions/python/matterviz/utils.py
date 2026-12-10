"""Package paths, element lookups and label/Series alignment helpers."""

from __future__ import annotations

import os
from collections.abc import Mapping
from typing import Any

import numpy as np
import pandas as pd

from matterviz.formula import ELEMENTS


PKG_DIR: str = os.path.dirname(__file__)
ROOT: str = os.path.dirname(PKG_DIR)

element_symbols: dict[int, str] = dict(enumerate(ELEMENTS, start=1))


def check_unique_labels(labels: Any, name: str) -> None:
    """Raise ValueError naming the repeated labels of a pd.Index or a Series' index,
    which dict conversion would silently drop. Other types pass unchecked.
    """
    index = labels.index if isinstance(labels, pd.Series) else labels
    if isinstance(index, pd.Index) and index.has_duplicates:
        dupes = index[index.duplicated()].unique().tolist()
        raise ValueError(f"{name} must be unique, got duplicates {dupes}")


def series_name(values: Any, default: str) -> str:
    """Name of a pandas Series (any value's name attribute) as str, else default."""
    name = getattr(values, "name", None)
    return default if name is None else str(name)


def str_labels[T](labeled: Mapping[Any, T] | pd.Series) -> dict[str, T]:
    """Mapping (or pd.Series) with its keys as strings.

    Raises:
        ValueError: If keys share a string form (e.g. 1 and "1", or a repeated
            Series index label).
    """
    as_str = {str(key): val for key, val in labeled.items()}
    if len(as_str) < len(labeled):
        keys = list(labeled.keys())
        raise ValueError(f"labels must be unique as strings, got {keys}")
    return as_str


def align_series(*values: Any) -> list[Any]:
    """Align the pandas Series among values (top-level or values of a Mapping, like
    a dict of named predictions) on their shared index labels (inner join, in the
    first Series' order), so paired data match by label rather than position. Other
    values pass through unchanged. A no-op if fewer than 2 Series or all their
    indexes are equal.

    Raises:
        ValueError: If a Series index has duplicates, the indexes share no label, or
            they differ while plain arrays (which can't be aligned) are present.
    """
    flat = [
        val
        for value in values
        for val in (value.values() if isinstance(value, Mapping) else [value])
    ]
    all_series = [val for val in flat if isinstance(val, pd.Series)]
    if len(all_series) < 2:
        return list(values)
    for srs in all_series:
        check_unique_labels(srs, f"index of Series {srs.name!r} (to align on)")
    first_index = all_series[0].index
    if all(srs.index.equals(first_index) for srs in all_series[1:]):
        return list(values)
    if plain := [
        type(val).__name__
        for val in flat
        # nested dicts (e.g. per-classifier kwargs) count as unalignable too
        if not isinstance(val, pd.Series | str | None)
        and (isinstance(val, Mapping) or np.ndim(val) > 0)
    ]:
        raise ValueError(
            f"can't align pandas Series with differing indexes against unlabeled "
            f"{plain}: pass all as Series or all as arrays"
        )
    common = first_index
    for srs in all_series[1:]:
        common = common.intersection(srs.index, sort=False)
    if common.empty:
        names = [srs.name for srs in all_series]
        raise ValueError(f"pandas Series {names} share no index labels to align on")

    def aligned(val: Any) -> Any:
        """Val reindexed to the common labels if a Series, else val."""
        return val.loc[common] if isinstance(val, pd.Series) else val

    return [
        {key: aligned(val) for key, val in value.items()}
        if isinstance(value, Mapping)
        else aligned(value)
        for value in values
    ]
