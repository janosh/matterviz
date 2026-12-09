"""Plot functions for classification tasks: confusion matrices, ROC and
precision-recall curves.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any, Literal

import numpy as np
import pandas as pd
from numpy.typing import ArrayLike

from matterviz.utils import align_series, df_to_arrays
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.heatmap_matrix import HeatmapMatrixWidget
from matterviz.widgets.scatter_plot import ScatterPlotWidget


def _classification_metrics(conf_mat: np.ndarray) -> dict[str, float]:
    """Accuracy, plus precision, recall, F1 and MCC for binary confusion matrices
    (rows = true, columns = predicted, class 1 positive).
    """
    conf_mat = np.asarray(conf_mat, dtype=float)  # int64 MCC products overflow
    metrics = {"Acc": conf_mat.diagonal().sum() / conf_mat.sum()}
    if conf_mat.shape == (2, 2):
        tn, fp, fn, tp = conf_mat.ravel()
        precision = tp / (tp + fp) if tp + fp > 0 else 0
        recall = tp / (tp + fn) if tp + fn > 0 else 0
        mcc_denom = (tp + fp) * (tp + fn) * (tn + fp) * (tn + fn)
        metrics |= {
            "Prec": precision,
            "Rec": recall,
            "F1": 2 * precision * recall / (precision + recall)
            if precision + recall > 0
            else 0,
            "MCC": (tp * tn - fp * fn) / np.sqrt(mcc_denom) if mcc_denom > 0 else 0,
        }
    return {key: float(val) for key, val in metrics.items()}


def _label_pairs(y_true: Any, y_pred: Any) -> np.ndarray:
    """y_true and y_pred as rows of a (2, n) object array, Series paired by index
    label, pairs with a missing label (NaN, None, pd.NA) dropped: no class counts them.

    Raises:
        ValueError: If y_true and y_pred differ in length.
    """
    y_true, y_pred = align_series(y_true, y_pred)
    if len(y_true) != len(y_pred):
        raise ValueError(f"{len(y_true)=} and {len(y_pred)=} must be equal")
    labels = np.empty((2, len(y_true)), dtype=object)
    labels[:] = [list(y_true), list(y_pred)]
    return labels[:, ~pd.isna(labels).any(axis=0)]


def _label_confusion_matrix(
    y_true: Sequence[Any] | np.ndarray,
    y_pred: Sequence[Any] | np.ndarray,
    classes: Sequence[Any],
) -> np.ndarray:
    """Counts of (true, predicted) label pairs, rows and columns in classes order."""
    index_of = {cls: idx for idx, cls in enumerate(classes)}
    conf_mat = np.zeros((len(classes), len(classes)), dtype=int)
    rows, cols = [index_of[val] for val in y_true], [index_of[val] for val in y_pred]
    np.add.at(conf_mat, (rows, cols), 1)
    return conf_mat


def _binary_counts(
    targets: np.ndarray, probs: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """False and true positive counts when predicting positive for probabilities
    >= each distinct threshold (descending), as sklearn's
    confusion_matrix_at_thresholds: targets are 0/1, no NaN.
    """
    order = np.argsort(probs, kind="stable")[::-1]
    probs, targets = probs[order], targets[order]
    # last index of each run of tied probabilities (!= rather than np.diff, which
    # splits tied infinities as inf - inf = nan), plus the end of the curve
    threshold_idxs = np.r_[np.flatnonzero(probs[1:] != probs[:-1]), probs.size - 1]
    tps = np.cumsum(targets, dtype=float)[threshold_idxs]
    fps = 1 + threshold_idxs - tps
    return fps, tps, probs[threshold_idxs]


def _roc_curve(
    targets: np.ndarray, probs: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """False and true positive rates and thresholds (first one inf), as sklearn's
    roc_curve with drop_intermediate=True. Needs both classes in targets.
    """
    fps, tps, thresholds = _binary_counts(targets, probs)
    if fps.size > 2:  # drop points collinear with their neighbors (no corner)
        corners = (np.diff(fps, 2) != 0) | (np.diff(tps, 2) != 0)
        keep = np.r_[True, corners, True]
        fps, tps, thresholds = fps[keep], tps[keep], thresholds[keep]
    fps, tps = np.r_[0, fps], np.r_[0, tps]
    return fps / fps[-1], tps / tps[-1], np.r_[np.inf, thresholds]


def _precision_recall_curve(
    targets: np.ndarray, probs: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Precision, recall (decreasing, ending at precision 1, recall 0) and
    increasing thresholds, as sklearn's precision_recall_curve with
    drop_intermediate=True. Needs positives in targets.
    """
    fps, tps, thresholds = _binary_counts(targets, probs)
    if fps.size > 2:  # keep the first and last point of each recall level
        keep = np.r_[True, (np.diff(tps[:-1]) != 0) | (np.diff(tps[1:]) != 0), True]
        fps, tps, thresholds = fps[keep], tps[keep], thresholds[keep]
    precision, recall = tps / (tps + fps), tps / tps[-1]
    return np.r_[precision[::-1], 1], np.r_[recall[::-1], 0], thresholds[::-1]


def _f1_score(targets: np.ndarray, predictions: np.ndarray) -> float:
    """F1 score of binary predictions, 0 without positive targets or predictions
    (sklearn's f1_score with zero_division=0).
    """
    true_pos = np.count_nonzero(targets.astype(bool) & predictions)
    denom = np.count_nonzero(targets) + np.count_nonzero(predictions)
    return 2 * true_pos / denom if denom else 0.0


def confusion_matrix(
    conf_mat: Sequence[Sequence[float]] | np.ndarray | None = None,
    *,
    y_true: Sequence[Any] | np.ndarray | pd.Series | None = None,
    y_pred: Sequence[Any] | np.ndarray | pd.Series | None = None,
    x_labels: Sequence[str] | np.ndarray | None = None,
    y_labels: Sequence[str] | np.ndarray | None = None,
    normalize: bool = True,
    float_fmt: str = "",
    metrics: Mapping[str, str | None] | Sequence[str] = ("Acc",),
    **kwargs: Any,
) -> HeatmapMatrixWidget:
    """Plot a confusion matrix from a pre-computed matrix or raw class labels.

    Rows are true classes (y-axis, "Actual"), columns predicted classes (x-axis,
    "Predicted"). Cells show their (optionally normalized) values; requested metrics
    are appended to the x-axis title.

    Args:
        conf_mat (array | None): Pre-computed confusion matrix (rows = true classes).
            If None, computed from y_true and y_pred.
        y_true (array | None): True class labels.
        y_pred (array | None): Predicted class labels.
        x_labels (Sequence[str] | None): Predicted class labels. Inferred from the
            sorted unique values of y_true and y_pred when passing raw labels.
        y_labels (Sequence[str] | None): True class labels. Defaults to x_labels.
        normalize (bool): Normalize values to fractions of all samples (shown as
            percentages). Defaults to True.
        float_fmt (str): format_num spec for cell values. Defaults to ".1%" when
            normalizing, else ".0f".
        metrics (Mapping[str, str | None] | Sequence[str]): Metrics to show, as names
            or a {name: format spec or None for ".1%"} mapping. Available: "Acc"
            and, for 2 classes, "Prec", "Rec", "F1" and "MCC" (Matthews correlation
            coefficient), taking the second label as the positive class.
            Defaults to ("Acc",).
        **kwargs: Passed to HeatmapMatrixWidget, e.g. color_scale (default
            "interpolateBlues"), color_bar (default None: hidden), tile_size or
            x_axis/y_axis.

    Returns:
        HeatmapMatrixWidget: The confusion matrix heatmap.
    """
    float_fmt = float_fmt or (".1%" if normalize else ".0f")
    if (conf_mat is None) == (y_true is None) or (y_true is None) != (y_pred is None):
        raise ValueError("Must provide either conf_mat or both y_true and y_pred")
    if y_true is not None and y_pred is not None:
        y_true, y_pred = _label_pairs(y_true, y_pred)
        try:
            classes = sorted({*y_true, *y_pred})
        except TypeError as exc:
            label_types = sorted({type(val).__name__ for val in (*y_true, *y_pred)})
            raise ValueError(
                f"y_true and y_pred labels must be mutually sortable (one type), got "
                f"types {label_types}"
            ) from exc
        if x_labels is not None:  # order classes like x_labels (matched as strings)
            class_of = {str(cls): cls for cls in classes}
            if sorted(class_of) != sorted(map(str, x_labels)):
                raise ValueError(
                    f"{x_labels=} must name each class in y_true/y_pred: {classes}"
                )
            classes = [class_of[str(label)] for label in x_labels]
        if y_labels is not None and list(map(str, y_labels)) != list(map(str, classes)):
            raise ValueError("y_labels must equal x_labels when passing raw labels")
        conf_mat_arr = _label_confusion_matrix(y_true, y_pred, classes)
        x_labels = tuple(map(str, classes))
    else:
        conf_mat_arr = np.asarray(conf_mat, dtype=float)
    if x_labels is None:
        raise ValueError("Must provide x_labels when passing pre-computed conf_mat")
    if y_labels is None:
        y_labels = x_labels
    if conf_mat_arr.shape != (len(y_labels), len(x_labels)):
        raise ValueError(
            f"conf_mat shape {conf_mat_arr.shape} doesn't match "
            f"{len(y_labels)} y_labels x {len(x_labels)} x_labels"
        )
    if conf_mat_arr.sum() <= 0 or (conf_mat_arr < 0).any():
        raise ValueError(
            f"conf_mat must hold non-negative counts of at least one sample, got "
            f"{conf_mat_arr.tolist()}"
        )
    if normalize:
        conf_mat_arr = conf_mat_arr / conf_mat_arr.sum()

    if isinstance(metrics, str):  # one metric name, not a sequence of letters
        metrics = (metrics,)
    metric_fmts: Mapping[str, str | None] = (
        metrics if isinstance(metrics, Mapping) else dict.fromkeys(metrics)
    )
    # metrics need true and predicted classes in the same order on both axes: rows
    # naming the same classes as columns are reordered to match, differently named
    # axes (e.g. "Pred stable" vs "True stable") are aligned by position
    x_strs, y_strs = list(map(str, x_labels)), list(map(str, y_labels))
    metrics_mat = conf_mat_arr
    if metric_fmts and x_strs != y_strs and not set(x_strs).isdisjoint(y_strs):
        if sorted(x_strs) != sorted(y_strs) or len(set(x_strs)) != len(x_strs):
            raise ValueError(
                f"metrics need x_labels and y_labels to name the same classes (or "
                f"disjoint ones aligned by position), got {x_strs=} and {y_strs=}"
            )
        metrics_mat = conf_mat_arr[[y_strs.index(label) for label in x_strs]]
    available = _classification_metrics(metrics_mat)
    if unknown := set(metric_fmts) - set(available):
        raise ValueError(
            f"Unknown metrics {sorted(unknown)}. Available: {', '.join(available)}"
        )
    metrics_text = ", ".join(
        f"{name}={available[name]:{fmt or '.1%'}}" for name, fmt in metric_fmts.items()
    )
    x_title = f"Predicted ({metrics_text})" if metrics_text else "Predicted"
    defaults = {
        "show_values": float_fmt,
        "color_scale": "interpolateBlues",
        "x_axis": {"label": x_title},
        "y_axis": {"label": "Actual"},
        "gap": "4px",
        "color_bar": None,  # cells print their values
    }
    return HeatmapMatrixWidget(
        x_items=list(x_labels),
        y_items=list(y_labels),
        values=conf_mat_arr.tolist(),
        **with_defaults(defaults, kwargs),
    )


type Predictions = ArrayLike | str | Mapping[str, ArrayLike | dict[str, Any]]


# SVG stroke-dasharrays cycled over classifiers to tell overlapping curves apart
LINE_DASHES = ("", "6 4", "2 3", "8 3 2 3", "12 4", "2 6")


def _classifier_series(
    targets: ArrayLike | str,
    probs_positive: Predictions,
    df: pd.DataFrame | None,
    *,
    build_series: Callable[[str, np.ndarray, np.ndarray], tuple[dict[str, Any], float]],
    required_classes: tuple[float, ...],
) -> list[dict[str, Any]]:
    """One line series per classifier (arguments as in roc_curve), sorted by the
    score build_series returns with each series dict from (name, binary targets,
    probabilities) without NaN rows. Each classifier's targets must hold
    required_classes (0 negative, 1 positive) for its curve to be defined.
    """
    if df is not None:
        if not isinstance(targets, str):
            raise ValueError(
                f"when passing a DataFrame, targets must be a column name, got "
                f"{type(targets).__name__}"
            )

        # column labels (str or int), or a list of them for several models; arrays
        # could misalign with the rows dropped for NaN
        def is_label(val: Any) -> bool:
            return isinstance(val, str | int) and not isinstance(val, bool)

        is_list = isinstance(probs_positive, list)
        is_label_list = is_list and all(map(is_label, probs_positive))
        if not (is_label(probs_positive) or is_label_list):
            raise TypeError(
                "when passing a DataFrame, probs_positive must be a column name or "
                f"list of them, got {type(probs_positive).__name__}. Pass df=None to "
                "use arrays or a dict of predictions."
            )
        # NaN rows drop per classifier below, not jointly for all of them
        targets, probs_positive = df_to_arrays(
            df, targets, probs_positive, dropna=False
        )

    # {name: {"probs_positive": array, **series_kwargs}}, a lone array named ""
    curves_dict: dict[str, dict[str, Any]] = {"": {"probs_positive": probs_positive}}
    if isinstance(probs_positive, Mapping):
        curves_dict = {
            name: probs if isinstance(probs, dict) else {"probs_positive": probs}
            for name, probs in probs_positive.items()
        }
        if missing := [
            name for name, cfg in curves_dict.items() if "probs_positive" not in cfg
        ]:
            raise ValueError(
                f"probs_positive key is required for all classifiers when passing "
                f"a dict of dicts, but missing for {missing}"
            )
    if df is None:  # pair Series by index label, not position, nested ones included
        probs_by_name = {
            name: cfg["probs_positive"] for name, cfg in curves_dict.items()
        }
        targets, probs_by_name = align_series(targets, probs_by_name)
        curves_dict = {
            name: {**cfg, "probs_positive": probs_by_name[name]}
            for name, cfg in curves_dict.items()
        }
    raw_targets = np.asarray(targets, dtype=float)
    labels = set(np.unique(raw_targets[~np.isnan(raw_targets)]).tolist())
    if not (labels <= {0, 1} or labels <= {-1, 1}):  # e.g. {1, 2} would invert
        raise ValueError(f"targets must be 0/1 or -1/1 labels, got {sorted(labels)}")
    # 1 is the positive class, 0 or -1 negative, NaN stays NaN
    targets = np.where(np.isnan(raw_targets), np.nan, raw_targets == 1)
    scored_series = []
    for idx, (name, curve_cfg) in enumerate(curves_dict.items()):
        series_kwargs = dict(curve_cfg)  # don't mutate caller-supplied dicts
        curve_probs = np.asarray(series_kwargs.pop("probs_positive"), dtype=float)
        if curve_probs.shape != targets.shape:
            raise ValueError(
                f"Classifier {name or 'probs_positive'!r} has probabilities of shape "
                f"{curve_probs.shape}, expected one per target {targets.shape}"
            )
        no_nan = ~np.isnan(targets) & ~np.isnan(curve_probs)
        present = set(np.unique(targets[no_nan]).tolist())
        if missing := [f"{cls:g}" for cls in required_classes if cls not in present]:
            # report the given labels (e.g. -1 or 2), not the 0/1 classes they map to
            labels = [f"{label:g}" for label in np.unique(raw_targets[no_nan])]
            raise ValueError(
                f"Classifier {name or 'probs_positive'!r} has no targets of class "
                f"{' and '.join(missing)} (label 1 is positive, 0 or -1 negative; "
                f"after dropping NaN rows, got labels {labels}), so its curve is "
                "undefined"
            )
        # metadata DataFrame columns (e.g. thresholds, whose first ROC one is inf)
        # sync as binary arrays, non-finite values as None
        series, score = build_series(name, targets[no_nan], curve_probs[no_nan])
        # undefined rates (e.g. FPR without negative samples) are NaN: not plottable
        finite = np.isfinite(series["x"]) & np.isfinite(series["y"])
        series["x"], series["y"] = series["x"][finite], series["y"][finite]
        series["metadata"] = series["metadata"][finite]
        line_style = {"width": 2, "dash": LINE_DASHES[idx % len(LINE_DASHES)]}
        series |= {"markers": "line", "line_style": line_style} | series_kwargs
        scored_series.append((score, series))
    scored_series.sort(key=lambda pair: pair[0], reverse=True)
    return [series for _, series in scored_series]


def roc_curve(
    targets: ArrayLike | str,
    probs_positive: Predictions,
    *,
    df: pd.DataFrame | None = None,
    no_skill: dict[str, Any] | Literal[False] | None = None,
    **kwargs: Any,
) -> ScatterPlotWidget:
    """Plot receiver operating characteristic (ROC) curves, one per classifier,
    sorted by AUC (descending).

    Args:
        targets (ArrayLike | str): Ground truth binary labels (0/1 or -1/1)
        probs_positive (Predictions): Either:
            - Predicted probabilities for positive class, or
            - dict of form {"name": probabilities}, or
            - dict of form {"name": {"probs_positive": np.array, **series_kwargs}}
              with matterviz series overrides like color or line_style
        df (pd.DataFrame | None): Optional DataFrame containing targets and
            probs_positive columns
        no_skill (dict[str, Any] | False): matterviz RefLine overrides (e.g. style,
            annotation, merged one level deep into the defaults) for the no-skill
            diagonal, or False to hide it.
        **kwargs: Passed to ScatterPlotWidget, e.g. x_axis, y_axis, styles.

    Raises:
        ValueError: If a classifier's targets lack either class.

    Returns:
        ScatterPlotWidget: ROC curves with point metadata holding the thresholds.
    """

    def build_series(
        name: str, binary_targets: np.ndarray, probs: np.ndarray
    ) -> tuple[dict[str, Any], float]:
        """ROC curve series of one classifier and its AUC."""
        fpr, tpr, thresholds = _roc_curve(binary_targets, probs)
        roc_auc = float(np.trapezoid(tpr, fpr))
        label = f"{name} · AUC={roc_auc:.2f}" if name else f"AUC={roc_auc:.2f}"
        series = {
            "x": fpr,
            "y": tpr,
            "label": label,
            "metadata": pd.DataFrame({"threshold": thresholds}),
        }
        return series, roc_auc

    # ROC rates need both classes (FPR is 0/0 without negatives, TPR without positives)
    series = _classifier_series(
        targets, probs_positive, df, build_series=build_series, required_classes=(0, 1)
    )
    ref_lines = []
    if no_skill is not False:
        diagonal = {
            "type": "segment",
            "p1": [0, 0],
            "p2": [1, 1],
            "style": {"color": "gray", "dash": "6 4"},
            "label": "No skill",
            "annotation": {"text": "No skill", "position": "center", "color": "gray"},
        }
        ref_lines.append(with_defaults(diagonal, no_skill or {}))
    defaults = {
        "ref_lines": ref_lines,
        "x_axis": {"label": "False Positive Rate"},
        "y_axis": {"label": "True Positive Rate"},
        "x_range": [0, 1.05],
        "y_range": [0, 1.05],
    }
    return ScatterPlotWidget(series=series, **with_defaults(defaults, kwargs))


def precision_recall_curve(
    targets: ArrayLike | str,
    probs_positive: Predictions,
    *,
    df: pd.DataFrame | None = None,
    no_skill: dict[str, Any] | Literal[False] | None = None,
    **kwargs: Any,
) -> ScatterPlotWidget:
    """Plot precision-recall curves, one per classifier, sorted by F1 score
    (descending, predicting positive for probabilities >= 0.5).

    Args:
        targets (ArrayLike | str): Ground truth binary labels (0/1 or -1/1)
        probs_positive (Predictions): Either:
            - Predicted probabilities for positive class, or
            - dict of form {"name": probabilities}, or
            - dict of form {"name": {"probs_positive": np.array, **series_kwargs}}
              with matterviz series overrides like color or line_style
        df (pd.DataFrame | None): Optional DataFrame containing targets and
            probs_positive columns
        no_skill (dict[str, Any] | False): matterviz RefLine overrides (e.g. style,
            annotation, merged one level deep) for the no-skill baselines (one
            horizontal line per distinct positive-class prevalence), or False to
            hide them.
        **kwargs: Passed to ScatterPlotWidget, e.g. x_axis, y_axis, styles.

    Raises:
        ValueError: If a classifier's targets have no positives.

    Returns:
        ScatterPlotWidget: PR curves with point metadata holding thresholds and F1.
    """
    baselines: dict[float, list[str]] = {}

    def build_series(
        name: str, binary_targets: np.ndarray, probs: np.ndarray
    ) -> tuple[dict[str, Any], float]:
        """PR curve series of one classifier and its F1 score, recording its
        positive-class prevalence for the no-skill baseline.
        """
        # thresholds that don't change the plotted step curve are dropped (like for
        # ROC): 200k samples would otherwise sync ~200k points of metadata
        precision_curve, recall_curve, thresholds = _precision_recall_curve(
            binary_targets, probs
        )
        baselines.setdefault(float(np.mean(binary_targets == 1)), []).append(name)
        product = precision_curve * recall_curve
        with np.errstate(divide="ignore", invalid="ignore"):
            f1_curve = 2 * product / (precision_curve + recall_curve)
        f1_curve = np.nan_to_num(f1_curve)  # 0/0 where precision = recall = 0
        f1_score = _f1_score(binary_targets, probs >= 0.5)
        # the last PR point (recall 0, precision 1) has no threshold
        thresholds = np.append(thresholds, np.nan)
        label = f"{name} · F1={f1_score:.2f}" if name else f"F1={f1_score:.2f}"
        series = {
            "x": recall_curve,
            "y": precision_curve,
            "label": label,
            "metadata": pd.DataFrame({"threshold": thresholds, "f1": f1_curve}),
        }
        return series, f1_score

    # recall is 0/0 without positives, while all-positive targets give a valid curve
    series = _classifier_series(
        targets, probs_positive, df, build_series=build_series, required_classes=(1,)
    )
    ref_lines = []
    if no_skill is not False:
        for prevalence, names in baselines.items():
            label = (
                f"No skill ({', '.join(names)})" if len(baselines) > 1 else "No skill"
            )
            baseline = {
                "type": "horizontal",
                "y": prevalence,
                "style": {"color": "gray", "dash": "6 4"},
                "label": label,
                "annotation": {"text": label, "position": "end", "color": "gray"},
            }
            ref_lines.append(with_defaults(baseline, no_skill or {}))
    defaults = {
        "ref_lines": ref_lines,
        "x_axis": {"label": "Recall"},
        "y_axis": {"label": "Precision"},
    }
    return ScatterPlotWidget(series=series, **with_defaults(defaults, kwargs))
