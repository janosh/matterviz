"""Package path, element lookups, input checks and label/Series alignment helpers."""

from __future__ import annotations

import gzip
import json
import os
from collections.abc import Mapping
from datetime import date
from typing import Any

import numpy as np
import pandas as pd


PKG_DIR: str = os.path.dirname(__file__)

# MatterViz's element table, one row per element in Z order with the symbol as index.
# The file is a symlink to src/lib/element/data.json.gz, which wheel and sdist ship as
# a regular file
with gzip.open(f"{PKG_DIR}/element_data.json.gz", "rt", encoding="utf-8") as file:
    element_data: pd.DataFrame = pd.DataFrame(json.load(file)).set_index("symbol")


def as_array(values: Any) -> np.ndarray:
    """``np.asarray``, except that masked entries become NaN and dates of any type the
    epoch milliseconds of MatterViz's time axes (naive ones as UTC, NaT as NaN).

    Raises:
        TypeError: For durations, whose numbers depend on their unit.
    """
    if isinstance(values, np.ma.MaskedArray):  # pandas fills the gaps per dtype
        values = pd.Series(values.ravel()).to_numpy().reshape(values.shape)
    arr = np.asarray(values)
    if arr.dtype.kind == "m":
        raise TypeError(f"divide {arr.dtype} values by their unit to plot them")
    if arr.dtype.kind != "M" and not (
        arr.dtype == object
        and arr.size
        and all(isinstance(val, date) for val in arr.flat)
    ):
        return arr
    times = pd.to_datetime(arr.ravel(), utc=True) - pd.Timestamp(0, tz="UTC")
    return (times / pd.Timedelta(1, "ms")).to_numpy(float).reshape(arr.shape)


def require_finite(values: Any, name: str) -> np.ndarray:
    """Values as a float array, raising ValueError naming how many are NaN or
    infinite. Plot functions call this on numeric input instead of dropping such
    values silently.
    """
    array = np.asarray(as_array(values), dtype=float)
    n_bad = int((~np.isfinite(array)).sum())
    if n_bad:
        raise ValueError(
            f"{name} has {n_bad} non-finite (NaN/inf) of {array.size} values. Drop "
            "or replace them before plotting."
        )
    return array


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
    """Mapping (or pd.Series, or the columns of a pd.DataFrame) with its keys as
    strings.

    Raises:
        ValueError: If keys share a string form (e.g. 1 and "1", or a repeated
            Series index label).
    """
    as_str = {str(key): val for key, val in labeled.items()}
    if len(as_str) < len(keys := list(labeled.keys())):
        raise ValueError(f"labels must be unique as strings, got {keys}")
    return as_str


def align_series(*values: Any) -> list[Any]:
    """Order the pandas Series among values (top-level or values of a Mapping, like
    a dict of named predictions) like the first, so paired data match by index label
    rather than position. Other values pass through unchanged. A no-op if fewer than
    2 Series or all their indexes are equal.

    Raises:
        ValueError: If the indexes differ and one has duplicates, they don't hold
            the same labels (pairing would silently drop the others' rows), or plain
            arrays (which can't be aligned) are present.
    """
    flat = [
        val
        for value in values
        for val in (value.values() if isinstance(value, Mapping) else [value])
    ]
    all_series = [val for val in flat if isinstance(val, pd.Series)]
    if len(all_series) < 2:
        return list(values)
    first_index = all_series[0].index
    if all(srs.index.equals(first_index) for srs in all_series[1:]):
        return list(values)
    for srs in all_series:
        check_unique_labels(srs, f"index of Series {srs.name!r} (to align on)")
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
    for srs in all_series[1:]:
        n_shared = len(first_index.intersection(srs.index))
        if n_shared < max(len(first_index), len(srs.index)):
            raise ValueError(
                f"pandas Series {all_series[0].name!r} and {srs.name!r} share "
                f"{n_shared} of their {len(first_index)} and {len(srs.index)} index "
                "labels. Reduce them to the rows to plot first, e.g. with "
                "pd.concat([...], axis=1, join='inner')."
            )

    def aligned(val: Any) -> Any:
        """Val in the first Series' order if a Series, else val."""
        return val.loc[first_index] if isinstance(val, pd.Series) else val

    return [
        {key: aligned(val) for key, val in value.items()}
        if isinstance(value, Mapping)
        else aligned(value)
        for value in values
    ]
