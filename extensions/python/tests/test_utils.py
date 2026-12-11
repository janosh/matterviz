"""Tests for matterviz.utils: finite checks, element lookups and align_series."""

from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
import pytest

from matterviz.formula import ELEMENTS
from matterviz.utils import align_series, element_data, require_finite


@pytest.mark.parametrize(
    ("values", "n_bad"),
    [([1, np.nan], 1), ([np.inf, -np.inf, 2.5], 2), (pd.Series([None, 1.0]), 1)],
)
def test_require_finite(values: Any, n_bad: int) -> None:
    """require_finite returns finite input as floats and counts what isn't."""
    finite = require_finite([1, 2.5], "x")
    assert finite.dtype == float
    assert finite.tolist() == [1.0, 2.5]
    match = rf"^x has {n_bad} non-finite \(NaN/inf\) of {len(values)} values"
    with pytest.raises(ValueError, match=match):
        require_finite(values, "x")


def test_element_data() -> None:
    """element_data is MatterViz's element table in Z order, indexed by symbol."""
    assert tuple(element_data.index) == ELEMENTS
    assert element_data.number.tolist() == list(range(1, 119))
    assert element_data.shape[1] == 47
    iron = element_data.loc["Fe", ["name", "atomic_mass", "electronegativity"]]
    assert iron.tolist() == ["Iron", 55.8452, 1.83]
    assert np.isnan(element_data.electronegativity["He"])  # JSON null


def test_align_series() -> None:
    """Series pair by index label (in the first Series' order), else pass."""
    xs = pd.Series([1.0, 2.0, 3.0], index=list("abc"), name="x")
    ys = pd.Series([30.0, 10.0, 20.0], index=list("cab"), name="y")
    x_al, y_al = align_series(xs, ys)
    np.testing.assert_array_equal(x_al, [1, 2, 3])
    np.testing.assert_array_equal(y_al, [10, 20, 30])  # pairs (1,10) (2,20) (3,30)
    # Series in a Mapping (e.g. named predictions) align too, other values pass
    x_al, preds, label = align_series(xs, {"m1": ys, "m2": ys[::-1]}, "label")
    assert label == "label"
    assert list(x_al.index) == list(preds["m1"].index) == list(preds["m2"].index)
    assert list(preds["m2"]) == [10, 20, 30]
    # equal indexes and fewer than 2 Series are no-ops, even beside plain arrays
    same = [xs, xs * 2, [7, 8, 9]]
    assert all(out is val for out, val in zip(align_series(*same), same, strict=True))
    assert align_series(ys, [1, 2, 3])[1] == [1, 2, 3]
    # as are equal indexes with repeated labels: only reordering needs unique ones
    repeated = pd.concat([xs, xs])
    assert align_series(repeated, repeated * 2)[0] is repeated


@pytest.mark.parametrize(
    ("values", "match"),
    [
        (
            (pd.Series([1], index=["a"]), pd.Series([2], index=["b"], name="y")),
            "None and 'y' share 0 of their 1 and 1 index labels",
        ),
        (  # an inner join dropped the unshared rows without a word
            (pd.Series([1, 2, 3], name="x"), pd.Series([1, 2, 3], [2, 3, 4], name="y")),
            "'x' and 'y' share 1 of their 3 and 3 index labels",
        ),
        (
            (pd.Series([1, 2], index=["a", "a"]), pd.Series([2, 3], index=["a", "b"])),
            r"must be unique, got duplicates \['a'\]",
        ),
        (
            (pd.Series([1, 2]), pd.Series([2, 3], index=[1, 0]), [4, 5]),
            r"against unlabeled \['list'\]",
        ),
        (
            (
                pd.Series([1, 2]),
                {"m1": pd.Series([2, 3], [1, 0]), "m2": {"probs_positive": [4, 5]}},
            ),
            r"against unlabeled \['dict'\]",
        ),
    ],
)
def test_align_series_raises(values: tuple[Any, ...], match: str) -> None:
    """Unshared or duplicate labels and plain arrays beside misaligned Series raise."""
    with pytest.raises(ValueError, match=match):
        align_series(*values)
