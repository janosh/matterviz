"""Tests for matterviz.classify: confusion matrices, ROC and precision-recall curves."""

# `.values` below is HeatmapMatrixWidget's trait, not a pandas attribute
# ruff: file-ignore[pandas-use-of-dot-values]

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pandas as pd
import pytest
import sklearn.metrics as skm

from matterviz.classify import (
    _pr_points,
    _roc_points,
    confusion_matrix,
    precision_recall_curve,
    roc_curve,
)


if TYPE_CHECKING:
    from collections.abc import Callable

    from matterviz.widgets.scatter_plot import ScatterPlotWidget

np_rng = np.random.default_rng(seed=0)
STR_LABELS = np.array(list("abc"))[np_rng.integers(0, 3, (2, 60))]
INT_LABELS = np_rng.integers(0, 2, (2, 60))
CURVES = [roc_curve, precision_recall_curve]


@pytest.mark.parametrize("normalize", ["all", "true", "pred", None])
@pytest.mark.parametrize("labels", [STR_LABELS, INT_LABELS, INT_LABELS.astype(bool)])
def test_confusion_matrix_matches_sklearn(
    labels: np.ndarray, normalize: Literal["all", "true", "pred"] | None
) -> None:
    """Counts and each normalization equal sklearn's, classes sorted on both axes."""
    widget = confusion_matrix(*labels, normalize=normalize)
    expected = skm.confusion_matrix(*labels, normalize=normalize)
    assert widget.values == expected.tolist()
    classes = [str(cls) for cls in np.unique(labels)]
    assert [item["key"] for item in widget.x_items] == classes
    assert widget.y_items == widget.x_items
    assert widget.show_values == (".0f" if normalize is None else ".1%")
    assert (widget.x_axis, widget.y_axis) == (
        {"label": "Predicted"},
        {"label": "Actual"},
    )
    assert (widget.color_scale, widget.color_bar) == ("interpolateBlues", None)


def test_confusion_matrix_inputs() -> None:
    """Counts frames, Series, Categoricals and widget traits are all taken."""
    y_true, y_pred = ["P", "N", "P", "N", "N"], ["P", "N", "N", "N", "N"]
    counts = [[3, 0], [1, 1]]  # rows/cols N, P: P is predicted once
    assert confusion_matrix(y_true, y_pred, normalize=None).values == counts
    # a class without predictions has no precision: missing cells, not 0
    by_pred = confusion_matrix(y_true[1:], y_pred[1:], normalize="pred")
    assert by_pred.values == [[0.75, None], [0.25, None]]
    # Series pair by index label, not position
    shuffled = pd.Series(y_pred).iloc[::-1]
    paired = confusion_matrix(pd.Series(y_true), shuffled, normalize=None)
    assert paired.values == counts
    # concatenated test folds repeat index labels
    folds = [pd.Series(labels, index=[0, 1, 2, 0, 1]) for labels in (y_true, y_pred)]
    for pair in (folds, [tuple(y_true), tuple(y_pred)]):
        assert confusion_matrix(*pair, normalize=None).values == counts
    # Categoricals order the classes and keep ones without samples
    dtype = pd.CategoricalDtype(["P", "N", "U"])
    ordered = confusion_matrix(
        pd.Series(y_true, dtype=dtype), pd.Series(y_pred, dtype=dtype), normalize=None
    )
    assert [item["key"] for item in ordered.x_items] == ["P", "N", "U"]
    assert ordered.values == [[1, 1, 0], [0, 3, 0], [0, 0, 0]]
    # pre-computed counts need not be square, traits override or merge into defaults
    frame = pd.DataFrame([[2, 0, 2], [1, 3, 0]], index=["x", "y"], columns=list("abc"))
    widget = confusion_matrix(
        frame, color_scale="interpolateReds", x_axis={"ticks": 3}, show_values=".2f"
    )
    assert widget.values == [[0.25, 0, 0.25], [0.125, 0.375, 0]]
    keys = [
        [item["key"] for item in items] for items in (widget.y_items, widget.x_items)
    ]
    assert keys == [["x", "y"], ["a", "b", "c"]]
    assert widget.x_axis == {"label": "Predicted", "ticks": 3}
    assert (widget.color_scale, widget.show_values) == ("interpolateReds", ".2f")


@pytest.mark.parametrize(
    ("args", "kwargs", "match"),
    [
        (([0, 1], [1, None]), {}, "must not have missing labels"),
        ((["a", np.nan], ["a", "a"]), {}, "must not have missing labels"),
        (([0, 1], [1]), {}, "All arrays must be of the same length"),
        (([0], pd.Series([1, 0])), {}, "All arrays must be of the same length"),
        ((pd.Series([0, 1]), pd.Series([0, 1], index=[5, 6])), {}, "share 0 of"),
        # labels alone would plot as a one-column "matrix" of counts
        ((["a", "b", "a"],), {}, "pass y_true and y_pred, or a 2D table of counts"),
        (([0, 1], [1, 1]), {"normalize": True}, "normalize=True must be one of"),
        (([[3, -1], [0, 2]],), {}, "needs non-negative counts of at least one sample"),
        ((np.zeros((2, 2)),), {}, "needs non-negative counts of at least one sample"),
        (([[1, np.nan]],), {}, "confusion matrix has 1 non-finite"),
        (([], []), {}, "needs non-negative counts of at least one sample"),
    ],
)
def test_confusion_matrix_errors(
    args: tuple, kwargs: dict[str, Any], match: str
) -> None:
    """Missing labels and invalid counts raise instead of being dropped."""
    with pytest.raises(ValueError, match=match):
        confusion_matrix(*args, **kwargs)


@pytest.mark.parametrize("n_samples", [2, 3, 10, 1000])
@pytest.mark.parametrize(
    "kind",
    ["random", "ties", "constant", "perfect", "inverted", "all_positive", "wide"],
)
def test_curves_match_sklearn(n_samples: int, kind: str) -> None:
    """ROC and PR points and ROC AUC equal sklearn's exactly, AP to 4 eps."""
    rng = np.random.default_rng(seed=n_samples)
    targets = rng.integers(0, 2, n_samples)
    targets[:2] = [0, 1]  # both classes
    if kind == "all_positive":
        targets[:] = 1
    scores = {
        "random": rng.random(n_samples),
        "ties": rng.integers(0, 4, n_samples) / 3,
        "constant": np.full(n_samples, 0.5),
        "perfect": targets + 0.5 * rng.random(n_samples),
        "inverted": -targets.astype(float),  # tied within each class
        "all_positive": rng.random(n_samples),
        "wide": 1e3 * rng.normal(size=n_samples),  # scores need not be probabilities
    }[kind]
    is_positive = targets == 1

    if kind != "all_positive":  # ROC needs negatives
        *roc_points, roc_auc = _roc_points(is_positive, scores)
        for ours, ref in zip(roc_points, skm.roc_curve(targets, scores), strict=True):
            np.testing.assert_array_equal(ours, ref)
        assert roc_auc == skm.roc_auc_score(targets, scores)
        if kind in (exact_auc := {"perfect": 1, "inverted": 0, "constant": 0.5}):
            assert roc_auc == exact_auc[kind]

    recall, precision, thresholds, avg_precision = _pr_points(is_positive, scores)
    ref_precision, ref_recall, ref_thresholds = skm.precision_recall_curve(
        targets, scores, drop_intermediate=True
    )
    np.testing.assert_array_equal(recall, ref_recall)
    np.testing.assert_array_equal(precision, ref_precision)
    # the last point (recall 0, precision 1) has no threshold
    np.testing.assert_array_equal(thresholds, [*ref_thresholds, np.nan])
    # sklearn sums the same nonzero terms over the full curve (ours drops points
    # that add 0), so only np.sum's pairwise order differs: measured <= 1.7 eps
    np.testing.assert_allclose(
        avg_precision,
        skm.average_precision_score(targets, scores),
        rtol=4 * np.finfo(float).eps,
        atol=0,
    )


def test_curve_widgets() -> None:
    """Curves are labeled by name and score, sorted by it, with thresholds as
    metadata and a no-skill reference line.
    """
    targets = np.array([0, 1, 0, 1, 1])
    probs = {"poor": [0.9, 0.1, 0.2, 0.8, 0.4], 0: [0.1, 0.9, 0.2, 0.8, 0.4]}
    roc = roc_curve(targets, probs)
    assert [srs["label"] for srs in roc.series] == ["0 · AUC=1.00", "poor · AUC=0.33"]
    fpr, tpr, thresholds = skm.roc_curve(targets, probs[0])
    best = roc.series[0]
    assert (best["x"], best["y"]) == (fpr.tolist(), tpr.tolist())
    # sklearn's first threshold (inf) syncs as None
    assert [meta["threshold"] for meta in best["metadata"]] == [None, 0.9, 0.4, 0.1]
    assert thresholds[1:].tolist() == [0.9, 0.4, 0.1]
    (diagonal,) = roc.ref_lines
    assert (diagonal["p1"], diagonal["p2"]) == ([0, 0], [1, 1])

    pr_curve = precision_recall_curve(targets, probs)
    labels = [srs["label"] for srs in pr_curve.series]
    assert labels == ["0 · AP=1.00", "poor · AP=0.59"]
    precision, recall, thresholds = skm.precision_recall_curve(
        targets, probs["poor"], drop_intermediate=True
    )
    worst = pr_curve.series[1]
    assert (worst["x"], worst["y"]) == (recall.tolist(), precision.tolist())
    # the last point (recall 0) has no threshold
    assert [meta["threshold"] for meta in worst["metadata"]] == [*thresholds, None]
    (baseline,) = pr_curve.ref_lines
    assert (baseline["type"], baseline["y"]) == ("horizontal", 0.6)  # prevalence
    for line in (diagonal, baseline):
        assert line["annotation"]["text"] == "No skill"
        assert line["style"] == {"color": "gray", "dash": "6 4"}


@pytest.mark.parametrize(
    ("curve_func", "x_label", "y_label"),
    [
        (roc_curve, "False Positive Rate", "True Positive Rate"),
        (precision_recall_curve, "Recall", "Precision"),
    ],
)
def test_curve_inputs(
    curve_func: Callable[..., ScatterPlotWidget], x_label: str, y_label: str
) -> None:
    """Series pair by index and name their curve, -1 is negative, traits pass on."""
    targets = np.array([0, 1, 1, 0, 1, 0, 1, 1, 0, 1])
    df_clf = pd.DataFrame({"target": targets, "prob": np_rng.random(len(targets))})
    expected = curve_func(targets, {"prob": df_clf["prob"].to_numpy()}).series
    shuffled = df_clf["prob"].sample(frac=1, random_state=0)
    for probs in (df_clf["prob"], shuffled, {"prob": shuffled}):
        assert curve_func(df_clf["target"], probs).series == expected
    unnamed = curve_func(targets, df_clf["prob"].to_numpy()).series[0]
    assert unnamed["label"] == expected[0]["label"].removeprefix("prob · ")
    assert curve_func(2 * targets - 1, df_clf["prob"]).series == expected
    assert curve_func(targets == 1, df_clf["prob"]).series == expected
    # ref_lines=[] hides the no-skill line, dict traits merge into the defaults
    widget = curve_func(targets, df_clf["prob"], ref_lines=[], x_axis={"format": ".0%"})
    assert widget.ref_lines == []
    assert widget.x_axis == {"label": x_label, "format": ".0%"}
    assert widget.y_axis == {"label": y_label}


@pytest.mark.parametrize("curve_func", CURVES)
@pytest.mark.parametrize(
    ("targets", "probs", "match"),
    [
        ([], [], "targets need (both classes|positives)"),
        (
            [0, 0, 0, 0],
            [0.1, 0.9, 0.8, 0.2],
            r"\(label 1 is positive.* labels \[0\.0\]",
        ),
        ([-1, -1], [0.1, 0.9], r"targets need .* got labels \[-1\.0\]"),
        ([0, 1, 1], [0.1, 0.2], r"shape \(2,\), expected one probability per target"),
        ([0, 1], [[0.1, 0.2], [0.3, 0.4]], r"shape \(2, 2\), expected one"),
        ([0, 1, 2], [0.1, 0.2, 0.3], r"must be 0/1 or -1/1 labels, got \[0\.0, 1\.0"),
        ([-1, 0, 1], [0.1, 0.2, 0.3], r"must be 0/1 or -1/1 labels, got \[-1\.0, 0\.0"),
        # 2 is no negative label: reading it as one inverted the curve (AUC 0)
        ([1, 2, 1, 2], [0.1, 0.9, 0.2, 0.8], r"0/1 or -1/1 labels, got \[1\.0, 2\.0\]"),
        ([0, 1, np.nan], [0.1, 0.9, 0.5], "targets has 1 non-finite"),
        ([0, 1, 1], {"m": [0.1, np.nan, 0.5]}, "probs_positive 'm' has 1 non-finite"),
        ([0, 1, 1], [0.1, np.inf, 0.5], "probs_positive '' has 1 non-finite"),
        ([0, 1], {0: [0.1, 0.9], "0": [0.2, 0.8]}, "labels must be unique as strings"),
    ],
)
def test_curve_errors(
    curve_func: Callable[..., ScatterPlotWidget], targets: Any, probs: Any, match: str
) -> None:
    """Invalid or non-finite targets and probabilities raise, naming the problem."""
    with pytest.raises(ValueError, match=match):
        curve_func(targets, probs)


def test_all_positive_targets() -> None:
    """ROC needs both classes, PR only positives."""
    probs = [0.1, 0.9, 0.8, 0.2]
    with pytest.raises(ValueError, match=r"targets need both classes .* \[1\.0\]"):
        roc_curve(np.ones(4), probs)
    widget = precision_recall_curve(np.ones(4), probs)
    assert widget.series[0]["label"] == "AP=1.00"
    assert widget.show_legend is True  # hidden for one series by default, AP with it
    assert set(widget.series[0]["y"]) == {1.0} == {widget.ref_lines[0]["y"]}
