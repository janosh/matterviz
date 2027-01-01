"""Plot functions for classification tasks: confusion matrices, ROC and
precision-recall curves.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pandas as pd

from matterviz.utils import align_series, require_finite, series_name, str_labels
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.heatmap_matrix import HeatmapMatrixWidget
from matterviz.widgets.scatter_plot import ScatterPlotWidget


if TYPE_CHECKING:
    from collections.abc import Callable

    from numpy.typing import ArrayLike

    # x, y, thresholds (one per point) and summary score of one classifier's curve
    type Curve = tuple[np.ndarray, np.ndarray, np.ndarray, float]


# axis whose sums divide the counts for each confusion_matrix(normalize=...)
_SUM_AXIS = {"all": None, "true": 1, "pred": 0}


def confusion_matrix(
    y_true: ArrayLike | pd.DataFrame,
    y_pred: ArrayLike | None = None,
    *,
    normalize: Literal["all", "true", "pred"] | None = "all",
    **kwargs: Any,
) -> HeatmapMatrixWidget:
    """Plot a confusion matrix: rows are true classes ("Actual"), columns predicted.

    Args:
        y_true (ArrayLike | pd.DataFrame): True class labels or, without y_pred,
            pre-computed counts (true classes as index, predicted as columns).
        y_pred (ArrayLike | None): Predicted class labels. pandas Series pair with
            y_true by index label. Classes are sorted, or all categories in their
            order for pandas Categoricals.
        normalize ("all" | "true" | "pred" | None): Show counts as fractions of all
            samples, of each true class (rows sum to 1 with the recall of each class
            on the diagonal) or of each predicted class (columns sum to 1, precision
            on the diagonal), or None for raw counts. Cells of a class without
            samples (0/0) are drawn as missing. Defaults to "all".
        **kwargs: HeatmapMatrixWidget traits, merged over the defaults show_values
            (".1%", ".0f" for counts), color_scale ("interpolateBlues"), color_bar
            (None: hidden), gap and the x_axis/y_axis titles.

    Returns:
        HeatmapMatrixWidget: The confusion matrix heatmap.

    Raises:
        ValueError: For missing labels, negative or non-finite counts or no samples.

    Examples:
        >>> widget = confusion_matrix(["a", "b", "b", "b"], ["a", "b", "a", "b"])
        >>> widget.values
        [[0.25, 0.0], [0.25, 0.5]]
    """
    if normalize not in (*_SUM_AXIS, None):
        raise ValueError(f"{normalize=} must be one of {list(_SUM_AXIS)} or None")
    if y_pred is None:
        if np.ndim(y_true) != 2:  # 1D labels as a table are a one-column "matrix"
            raise ValueError("pass y_true and y_pred, or a 2D table of counts alone")
        counts = pd.DataFrame(y_true)
    else:
        true, pred = (pd.Series(vals) for vals in align_series(y_true, y_pred))
        if true.isna().any() or pred.isna().any():
            raise ValueError("y_true and y_pred must not have missing labels")
        # keep all categories. As arrays: crosstab can't pair duplicate index labels
        counts = pd.crosstab(true.array, pred.array, dropna=False)
        # every class on both axes, also ones never true or never predicted
        classes = counts.index.union(counts.columns)
        counts = counts.reindex(index=classes, columns=classes, fill_value=0)
    values = require_finite(counts, "confusion matrix")
    if (values < 0).any() or not values.sum():
        raise ValueError(
            f"confusion matrix needs non-negative counts of at least one sample, got "
            f"{values.tolist()}"
        )
    if normalize is not None:
        with np.errstate(invalid="ignore"):  # 0/0 for classes without samples
            values = values / values.sum(axis=_SUM_AXIS[normalize], keepdims=True)
    defaults = {
        "show_values": ".0f" if normalize is None else ".1%",
        "color_scale": "interpolateBlues",
        "x_axis": {"label": "Predicted"},
        "y_axis": {"label": "Actual"},
        "gap": "4px",
        "color_bar": None,  # cells print their values
    }
    frame = pd.DataFrame(values, index=counts.index, columns=counts.columns)
    return HeatmapMatrixWidget(frame, **with_defaults(defaults, kwargs))


def _threshold_counts(
    is_positive: np.ndarray, scores: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """False and true positive counts when predicting positive for scores >= each
    distinct score (the thresholds, descending).
    """
    order = np.argsort(scores)[::-1]
    scores, is_positive = scores[order], is_positive[order]
    # last index of each run of tied scores
    last = np.r_[np.flatnonzero(np.diff(scores)), scores.size - 1]
    true_pos = np.cumsum(is_positive)[last]
    return 1 + last - true_pos, true_pos, scores[last]


def _roc_points(is_positive: np.ndarray, scores: np.ndarray) -> Curve:
    """False and true positive rates from (0, 0), their thresholds (the first inf)
    and the area under the curve, equal to sklearn's roc_curve (which drops points
    collinear with their neighbors) and roc_auc_score. Needs both classes.
    """
    false_pos, true_pos, thresholds = _threshold_counts(is_positive, scores)
    if false_pos.size > 2:
        corner = (np.diff(false_pos, 2) != 0) | (np.diff(true_pos, 2) != 0)
        keep = np.r_[True, corner, True]
        false_pos, true_pos = false_pos[keep], true_pos[keep]
        thresholds = thresholds[keep]
    fpr = np.r_[0, false_pos] / false_pos[-1]
    tpr = np.r_[0, true_pos] / true_pos[-1]
    return fpr, tpr, np.r_[np.inf, thresholds], float(np.trapezoid(tpr, fpr))


def _pr_points(is_positive: np.ndarray, scores: np.ndarray) -> Curve:
    """Recall (decreasing to 0, where precision is 1 without a threshold: NaN),
    precision, increasing thresholds and the average precision, equal to sklearn's
    precision_recall_curve(drop_intermediate=True), which keeps the first and last
    point of each recall level, and average_precision_score. Needs positives.
    """
    false_pos, true_pos, thresholds = _threshold_counts(is_positive, scores)
    if false_pos.size > 2:
        changes = np.diff(true_pos) != 0
        keep = np.r_[True, changes[:-1] | changes[1:], True]
        false_pos, true_pos = false_pos[keep], true_pos[keep]
        thresholds = thresholds[keep]
    recall = np.r_[true_pos[::-1] / true_pos[-1], 0]
    precision = np.r_[(true_pos / (true_pos + false_pos))[::-1], 1]
    avg_precision = float(-np.sum(np.diff(recall) * precision[:-1]))
    return recall, precision, np.r_[thresholds[::-1], np.nan], avg_precision


def _curve_series(
    targets: ArrayLike,
    probs_positive: ArrayLike | Mapping[Any, ArrayLike],
    curve: Callable[[np.ndarray, np.ndarray], Curve],
    metric: str,
    *,
    needs_negatives: bool,
) -> tuple[np.ndarray, list[dict[str, Any]]]:
    """Boolean targets and one line series per classifier, sorted by its curve's
    score (descending), which follows its name in the legend as metric.

    Raises:
        ValueError: For non-finite values, targets that are not 0/1 or -1/1 or lack
            a class the curve needs, or probabilities not shaped like targets.
    """
    if not isinstance(probs_positive, Mapping):  # a lone array, named if a Series
        probs_positive = {series_name(probs_positive, ""): probs_positive}
    targets, probs_positive = align_series(targets, str_labels(probs_positive))
    targets = require_finite(targets, "targets")
    labels = set(np.unique(targets).tolist())
    if not (labels <= {0, 1} or labels <= {-1, 1}):  # e.g. {1, 2} would invert
        raise ValueError(f"targets must be 0/1 or -1/1 labels, got {sorted(labels)}")
    is_positive = targets == 1
    if not is_positive.any() or (needs_negatives and is_positive.all()):
        raise ValueError(
            f"targets need {'both classes' if needs_negatives else 'positives'} "
            f"(label 1 is positive, 0 or -1 negative), got labels {sorted(labels)}"
        )
    scored = []
    for name, probs in probs_positive.items():
        scores = require_finite(probs, f"probs_positive {name!r}")
        if scores.shape != targets.shape or scores.ndim != 1:
            raise ValueError(
                f"probs_positive {name!r} has shape {scores.shape}, expected one "
                f"probability per target {targets.shape}"
            )
        x_vals, y_vals, thresholds, score = curve(is_positive, scores)
        label = f"{name} · {metric}={score:.2f}" if name else f"{metric}={score:.2f}"
        series = {
            "x": x_vals,
            "y": y_vals,
            "markers": "line",
            "label": label,
            # to look up the threshold of a hovered_point (non-finite ones are None)
            "metadata": pd.DataFrame({"threshold": thresholds}),
        }
        scored.append((score, series))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return is_positive, [series for _, series in scored]


_NO_SKILL = {"color": "gray", "dash": "6 4"}


def roc_curve(
    targets: ArrayLike,
    probs_positive: ArrayLike | Mapping[Any, ArrayLike],
    **kwargs: Any,
) -> ScatterPlotWidget:
    """Plot receiver operating characteristic (ROC) curves, one per classifier,
    sorted by the area under the curve (AUC, descending) shown in the legend.

    Args:
        targets (ArrayLike): Ground truth binary labels (0/1 or -1/1). pandas
            Series pair with predictions by index label.
        probs_positive (ArrayLike | Mapping): Predicted probabilities (or any score)
            of the positive class (a Series' name labels its curve), or a
            {name: probabilities} mapping of several classifiers.
        **kwargs: ScatterPlotWidget traits, merged over the default x_axis/y_axis
            titles and replacing ref_lines (the no-skill diagonal, ref_lines=[]
            hides it).

    Returns:
        ScatterPlotWidget: ROC curves with point metadata holding the thresholds.

    Raises:
        ValueError: For non-finite input or targets lacking a class.

    Examples:
        >>> widget = roc_curve([0, 0, 1, 1], {"model": [0.1, 0.4, 0.35, 0.8]})
        >>> [series["label"] for series in widget.series]
        ['model · AUC=0.75']
    """
    _, series = _curve_series(
        targets, probs_positive, _roc_points, "AUC", needs_negatives=True
    )
    diagonal = {
        "type": "segment",
        "p1": [0, 0],
        "p2": [1, 1],
        "style": _NO_SKILL,
        "annotation": {"text": "No skill", "position": "center", "color": "gray"},
    }
    defaults = {
        "ref_lines": [diagonal],
        "x_axis": {"label": "False Positive Rate"},
        "y_axis": {"label": "True Positive Rate"},
        "show_legend": True,  # a lone curve's legend holds its AUC
    }
    return ScatterPlotWidget(series=series, **with_defaults(defaults, kwargs))


def precision_recall_curve(
    targets: ArrayLike,
    probs_positive: ArrayLike | Mapping[Any, ArrayLike],
    **kwargs: Any,
) -> ScatterPlotWidget:
    """Plot precision-recall curves, one per classifier, sorted by the average
    precision (AP, descending) shown in the legend.

    Args:
        targets (ArrayLike): Ground truth binary labels (0/1 or -1/1). pandas
            Series pair with predictions by index label.
        probs_positive (ArrayLike | Mapping): Predicted probabilities (or any score)
            of the positive class (a Series' name labels its curve), or a
            {name: probabilities} mapping of several classifiers.
        **kwargs: ScatterPlotWidget traits, merged over the default x_axis/y_axis
            titles and replacing ref_lines (the no-skill precision, the fraction of
            positive targets; ref_lines=[] hides it).

    Returns:
        ScatterPlotWidget: PR curves with point metadata holding the thresholds.

    Raises:
        ValueError: For non-finite input or targets without positives.

    Examples:
        >>> widget = precision_recall_curve([0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8])
        >>> widget.series[0]["label"], widget.ref_lines[0]["y"]
        ('AP=0.83', 0.5)
    """
    is_positive, series = _curve_series(
        targets, probs_positive, _pr_points, "AP", needs_negatives=False
    )
    prevalence = {
        "type": "horizontal",
        "y": float(is_positive.mean()),
        "style": _NO_SKILL,
        "annotation": {"text": "No skill", "position": "end", "color": "gray"},
    }
    defaults = {
        "ref_lines": [prevalence],
        "x_axis": {"label": "Recall"},
        "y_axis": {"label": "Precision"},
        "show_legend": True,  # a lone curve's legend holds its AP
    }
    return ScatterPlotWidget(series=series, **with_defaults(defaults, kwargs))
