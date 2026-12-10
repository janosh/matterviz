"""Cluster material compositions: Magpie or one-hot embeddings, projected to 2D/3D
and plotted.
"""

from __future__ import annotations

import functools
import json
import math
import warnings
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pandas as pd
from pandas.api.types import is_bool_dtype, is_numeric_dtype

from matterviz.formula import (
    ELEMENTS,
    chemical_system,
    composition_dict,
    formula,
    fractional_composition,
    is_composition_like,
)
from matterviz.utils import PKG_DIR, align_series, series_name
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.scatter_plot import ScatterPlotWidget
from matterviz.widgets.scatter_plot_3d import ScatterPlot3DWidget


if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from numpy.typing import ArrayLike
    from sklearn.decomposition import PCA, KernelPCA
    from sklearn.manifold import TSNE, Isomap

    from matterviz.typing import CompositionLike


EmbeddingMethod = Literal["one-hot", "magpie"]
ProjectionMethod = Literal["pca", "tsne", "umap", "isomap", "kernel_pca"]
# axis titles of built-in projections, numbered per dimension
_PROJECTION_LABELS: dict[str, str] = {
    "pca": "Principal Component",
    "tsne": "t-SNE Component",
    "umap": "UMAP Component",
    "isomap": "Isomap Component",
    "kernel_pca": "Kernel PCA Component",
}


def _l2_normalize(features: np.ndarray) -> np.ndarray:
    """Rows scaled to unit L2 norm, near-zero rows (norm < 10 eps) unchanged, as in
    sklearn.preprocessing.normalize.
    """
    norms = np.sqrt(np.einsum("ij,ij->i", features, features))
    norms[norms < 10 * np.finfo(norms.dtype).eps] = 1
    return features / norms[:, None]


def magpie_featurize(
    compositions: Sequence[CompositionLike] | pd.Series,
    *,
    feature_subset: Sequence[str] | None = None,
) -> np.ndarray:
    """Magpie element-property features of chemical formulas or compositions, as
    matminer's ElementProperty "magpie" preset computes them (from a copy of its
    element table, without matminer). For other featurizations, pass a feature
    matrix or callable to cluster_compositions.

    Args:
        compositions (Sequence[CompositionLike] | pd.Series): chemical
            formulas, ``{element: amount}`` mappings or pymatgen Compositions.
        feature_subset (Sequence[str] | None): Feature labels to keep, in this order
            (matminer's ``ElementProperty.feature_labels()``, e.g. ``"MagpieData
            mean Number"``). Defaults to all 132.

    Returns:
        np.ndarray: Array of shape (n_compositions, n_features).

    Raises:
        ValueError: For unknown feature labels.
    """
    comps = [composition_dict(comp) for comp in compositions]
    props, table = _magpie_table()
    labels = [f"MagpieData {stat} {prop}" for prop in props for stat in _MAGPIE_STATS]
    # featurize each distinct composition once
    keys = [tuple(comp.items()) for comp in comps]
    featurized = {key: _magpie_stats(key, table) for key in dict.fromkeys(keys)}
    features = np.array([featurized[key] for key in keys]).reshape(
        len(comps), len(labels)
    )
    if feature_subset is not None:
        if unknown := [label for label in feature_subset if label not in labels]:
            raise ValueError(f"Unknown Magpie features {unknown}, expected {labels}")
        features = features[:, [labels.index(label) for label in feature_subset]]
    return features


_MAGPIE_STATS = ("minimum", "maximum", "range", "mean", "avg_dev", "mode")


@functools.cache
def _magpie_table() -> tuple[list[str], np.ndarray]:
    """Magpie property names and their (118 elements, n_props) values by atomic
    number, missing values filled with the property's mean as matminer does.
    """
    with open(f"{PKG_DIR}/magpie.json", encoding="utf-8") as file:
        data = json.load(file)
    return data["properties"], np.array(data["values"])


def _magpie_stats(
    element_amounts: tuple[tuple[str, float], ...], table: np.ndarray
) -> np.ndarray:
    """Matminer's PropertyStats of each property over a composition's elements:
    minimum, maximum, range, amount-weighted mean and mean absolute deviation, and
    the mode (value of the most abundant element, the smallest one on ties), as
    (n_props, 6) array. Columns reduce one at a time, as matminer's lists do, so
    the sums match it bit for bit. Mode ties are relative only (matminer's
    ``np.isclose`` also has an absolute 1e-8 tolerance), so scaling a composition
    never changes its features.
    """
    elements, amounts = zip(*element_amounts, strict=True)
    weights = np.array(amounts)
    columns = table[[ELEMENTS.index(elem) for elem in elements]].T  # (n_props, n_elems)
    stats = []
    for column in columns:
        mean = np.average(column, weights=weights)
        avg_dev = np.average(np.abs(column - mean), weights=weights)
        mode = column[np.isclose(weights, weights.max(), atol=0)].min()
        lo, hi = column.min(), column.max()
        stats.append((lo, hi, hi - lo, mean, avg_dev, mode))
    return np.array(stats)


def one_hot_encode(
    compositions: Sequence[CompositionLike] | pd.Series,
    *,
    normalize: bool = True,
    elements: Sequence[str] | None = None,
) -> np.ndarray:
    """One-hot encode chemical formulas or compositions.

    Args:
        compositions (Sequence[CompositionLike] | pd.Series): chemical
            formulas, ``{element: amount}`` mappings or pymatgen Compositions.
        normalize (bool): Whether to normalize the feature vectors to unit norm
            (default: True)
        elements (Sequence[str] | None): Element symbols to include in the one-hot
            encoding. If None (default), all elements in the periodic table will be
            used. Compositions with elements outside this list raise ValueError.

    Returns:
        np.ndarray: Array of shape (n_compositions, n_elements) with one-hot encoded
            compositions where each row corresponds to a composition and each column
            to an element's fraction in that composition.
    """
    elements = list(ELEMENTS if elements is None else elements)
    column_of = {element: idx for idx, element in enumerate(elements)}
    if len(column_of) != len(elements):
        raise ValueError(f"duplicate entries in {elements=}")

    comps = [composition_dict(comp) for comp in compositions]
    features = np.zeros((len(comps), len(elements)))

    for idx, comp in enumerate(comps):
        if missing := sorted(set(comp) - set(column_of)):
            raise ValueError(
                f"{formula(comp)} contains {missing}, which are not in {elements=}"
            )
        for element, fraction in fractional_composition(comp).items():
            features[idx, column_of[element]] = fraction

    return _l2_normalize(features) if normalize else features


def project_vectors(
    data: ArrayLike,
    *,
    method: ProjectionMethod | str = "pca",
    n_components: int = 2,
    random_state: int | None = 42,
    scale_data: bool = True,
    **kwargs: Any,
) -> tuple[np.ndarray, PCA | TSNE | Isomap | KernelPCA | Any]:
    """Project high-dimensional data to lower dimensions using various methods.

    Args:
        data (ArrayLike): Input data of shape (n_samples, n_features)
        method ("pca" | "tsne" | "umap" | "isomap" | "kernel_pca"): Projection
            method to use (default: "pca")
        n_components (int): Projection dimensions (2 or 3) (default: 2)
        random_state (int | None): Random seed for reproducibility
        scale_data (bool): Whether to standardize input columns before projection
            and rescale the projected coordinates to zero mean and unit overall
            variance (one shared factor for all axes, so aspect ratios are kept)
        **kwargs: Additional arguments passed to the projection method

    Returns:
        tuple[np.array, PCA | TSNE | Isomap | KernelPCA | Any]: A tuple containing:
            - Projected data array of shape (n_samples, n_components)
            - The fitted projection object (PCA, TSNE, UMAP, Isomap, or KernelPCA)

    Raises:
        ValueError: If method is invalid or n_components is too small
        ImportError: Without scikit-learn (the ``clustering`` extra), or for UMAP
            without umap-learn
    """
    try:
        from sklearn.decomposition import PCA, KernelPCA
        from sklearn.manifold import TSNE, Isomap
    except ImportError as exc:
        raise ImportError(
            "Projections need scikit-learn: pip install 'matterviz[clustering]'"
        ) from exc

    if n_components < 2:
        raise ValueError("n_components must be at least 2")
    data = np.asarray(data, dtype=float)

    n_samples = data.shape[0]
    if n_samples < n_components:
        raise ValueError(f"Need at least {n_components=} samples, got {n_samples}")

    if scale_data:  # standardize columns (std=0 kept as is), NaNs become 0
        std = np.nanstd(data, axis=0)
        data = (data - np.nanmean(data, axis=0)) / np.where(std == 0, 1, std)
        data = np.nan_to_num(data, nan=0.0)

    if method == "pca":
        # Exact SVD by default: svd_solver="auto" silently switches to randomized SVD
        # for e.g. 636x118 inputs, which rotates near-degenerate components.
        pca_kwargs = {"svd_solver": "full"} | kwargs
        reducer = PCA(
            n_components=n_components, random_state=random_state, **pca_kwargs
        )

    elif method == "tsne":
        # Adjust perplexity for small datasets
        default_perplexity = min(30, n_samples / 3)  # t-SNE default is 30
        tsne_kwargs = {
            "n_components": n_components,
            "perplexity": default_perplexity,
            "learning_rate": "auto",
            "init": "pca",
            "random_state": random_state,
        } | kwargs
        reducer = TSNE(**tsne_kwargs)

    elif method == "umap":
        if n_samples < n_components + 2:
            raise ValueError(
                f"UMAP needs at least n_components + 2 = {n_components + 2} samples, "
                f"got {n_samples}"
            )
        try:
            from umap import UMAP
        except ImportError as exc:
            raise ImportError("UMAP needs umap-learn: pip install umap-learn") from exc
        reducer = UMAP(n_components=n_components, random_state=random_state, **kwargs)

    elif method == "isomap":
        # Adjust n_neighbors for small datasets
        n_neighbors = kwargs.pop("n_neighbors", 5)
        if n_samples < 10 and n_neighbors > n_samples / 2:
            # Isomap needs n_neighbors < n_samples
            n_neighbors = min(max(2, int(n_samples / 2)), n_samples - 1)
            warnings.warn(
                f"Isomap: adjusted to {n_neighbors=} for {n_samples=}",
                UserWarning,
                stacklevel=2,
            )
        reducer = Isomap(n_components=n_components, n_neighbors=n_neighbors, **kwargs)

    elif method == "kernel_pca":
        reducer = KernelPCA(
            n_components=n_components,
            kernel=kwargs.pop("kernel", "rbf"),
            random_state=random_state,
            **kwargs,
        )
    else:
        raise ValueError(f"Unknown projection {method=}")

    projected_data = reducer.fit_transform(data)
    if scale_data:
        # One scale for all axes: per-axis standardization would stretch e.g. PC2 to
        # look as spread out as PC1.
        projected_data = projected_data - projected_data.mean(axis=0)
        scale = np.sqrt(np.mean(projected_data**2))
        projected_data = projected_data / (scale if scale > 0 else 1)
    return projected_data, reducer


# Category colors for show_chem_sys="color+shape" without a property
CHEM_SYS_COLORS = ("#636EFA", "#EF553B", "#00CC96", "#AB63FA", "#FFA15A")
# matterviz (d3) marker symbols for show_chem_sys="shape" (2D only)
CHEM_SYS_SYMBOLS = (
    "Circle", "Square", "Triangle", "Diamond", "Cross", "Star", "Wye", "Plus",
    "Times", "Triangle2", "Asterisk", "Square2", "Diamond2",
)  # fmt: skip

type Projector = PCA | TSNE | Isomap | KernelPCA | None


class ClusterScatterPlot(ScatterPlotWidget):
    """2D composition cluster widget carrying the fitted ``projector`` (None for
    custom or pre-computed projections) and the ``embeddings`` that were projected.
    ``embeddings`` rows follow the compositions' order.
    """

    projector: Projector = None
    embeddings: np.ndarray | None = None


class ClusterScatterPlot3D(ScatterPlot3DWidget):
    """3D composition cluster widget with ``projector`` and ``embeddings`` (see
    ClusterScatterPlot).
    """

    projector: Projector = None
    embeddings: np.ndarray | None = None


ShowChemSys = Literal["color", "shape", "color+shape"]
# matterviz ColorScale: a d3 interpolator name or a {scheme, type, ...} dict
type ColorScale = str | dict[str, Any]


def _formula(comp: Any) -> str:
    """Formula of a composition-like value, other values (e.g. labels next to
    pre-computed coordinates) as str.
    """
    if isinstance(comp, str) or not is_composition_like(comp):
        return str(comp)
    return formula(composition_dict(comp))


def cluster_compositions(  # ruff: ignore[too-many-statements]
    compositions: Sequence[CompositionLike] | pd.Series,
    *,
    properties: ArrayLike | pd.Series | None = None,
    embedding_method: EmbeddingMethod
    | Callable[..., np.ndarray]
    | ArrayLike = "magpie",
    projection: ProjectionMethod | Callable[..., np.ndarray] | ArrayLike,
    n_components: int = 2,
    marker_size: float = 8,
    show_chem_sys: ShowChemSys | None = None,
    color_discrete_map: Mapping[str, str] | None = None,
    embedding_kwargs: dict[str, Any] | None = None,
    projection_kwargs: dict[str, Any] | None = None,
    sort: bool = True,
    show_projection_stats: bool = True,
    color_scale: ColorScale = "interpolateViridis",
    annotate_points: Callable[[pd.Series], str | dict[str, Any] | None] | None = None,
    **kwargs: Any,
) -> ClusterScatterPlot | ClusterScatterPlot3D:
    """Plot chemical composition clusters with optional property coloring.

    Gives a 2D or 3D scatter plot of chemical compositions, using various
    embedding and dimensionality reduction techniques to visualize the relationships
    between different materials.

    Args:
        compositions (Sequence | pd.Series): Chemical formulas, ``{element: amount}``
            mappings or pymatgen Compositions, e.g. ``df["composition"]``.
        properties (ArrayLike | pd.Series | None): One value per composition to
            color points by: numbers on a color scale, other values as categories.
            Its Series name (default "property") titles the color bar and tooltip,
            and a Series pairs with compositions by index label. (default: None)
        embedding_method ("one-hot" | "magpie" | str | Callable):
            Method to convert compositions to vectors (default: "magpie"). Options:
            - "one-hot": One-hot encoding of element fractions
            - "magpie": matminer's Magpie element-property features
            - Callable: Custom embedding function (any other featurization, e.g.
              matminer presets) that takes (N, ) array of compositions and returns
              (N, D) array of values where D is the number of dimensions in the
              embedding space.
            - Array: (N, D) pre-computed embeddings, e.g. ``np.stack(df["emb"])``.
        projection: Method to reduce embedding dimensionality or pre-computed
            coordinates
            - "pca": Principal Component Analysis (linear)
            - "tsne": t-distributed Stochastic Neighbor Embedding (non-linear)
            - "umap": Uniform Manifold Approximation and Projection (non-linear)
            - "isomap": Isometric Feature Mapping (non-linear)
            - "kernel_pca": Kernel Principal Component Analysis (non-linear)
            - Callable: Custom projection function that takes (N, D) array of values and
              returns (N, n_components) projected array where n_components is 2 or 3 and
              D is the number of dimensions in the embedding space.
            - Array: (N, n_components) pre-computed coordinates.
        n_components (int): Projection dimensions (2 or 3) (default: 2)
        marker_size (float): Marker diameter in px (default: 8)
        show_chem_sys (ShowChemSys | None): How to visualize chemical systems
            (one legend series per system):
            - "color": Color points by chemical system (if no property)
            - None: Don't use chemical system visualization
            - "shape": Use different marker shapes for different chemical systems
              (2D only, works best with <= 13 different chemical systems)
            - "color+shape": Use both colors and shapes to distinguish chemical
              systems (2D only)
            (default: None)
        color_discrete_map (dict[str, str] | None): Optional mapping of categorical
            property values (or chemical systems, without a categorical property) to
            CSS colors (default: None)
        embedding_kwargs (dict[str, Any] | None): Additional keyword arguments for the
            embedding function (default: None)
        projection_kwargs (dict[str, Any] | None): Additional keyword arguments for the
            projection function (default: None)
        sort (bool): Plot points in ascending order of numeric property values, so
            the highest are drawn last (default: True).
        show_projection_stats (bool): Whether to show projection statistics
            (default: True). PCA shows the variance explained by each component in
            the axis titles. In 2D, t-SNE (perplexity, learning rate), UMAP
            (n_neighbors, min_dist), Isomap (n_neighbors, metric) and Kernel PCA
            (kernel, gamma) parameters are shown in an annotation badge.
        color_scale (str | dict): matterviz ColorScale for numeric property colors:
            a d3 interpolator name or a dict with keys scheme and type ("linear",
            "log" leaving non-positive values uncolored, "arcsinh" for large positive
            and negative values, linear for |x| < 1, or {"type": "arcsinh",
            "threshold": float} to set where it turns logarithmic) (default:
            "interpolateViridis").
        annotate_points (Callable[[pd.Series], str | dict[str, Any] | None] | None):
            2D only. Function returning a text label for each point (or a matterviz
            LabelStyle dict like {"text": ..., "font_size": "10px"}, or None for no
            label). Takes each point's pandas Series row of composition, property
            (if given) and projected coordinates (e.g. 'pca1', 'pca2'), named by its
            compositions index label (position for non-Series).
        **kwargs: Passed to ScatterPlotWidget or ScatterPlot3DWidget
            (depending on n_components)

    Returns:
        ClusterScatterPlot | ClusterScatterPlot3D: Scatter widget (2D or 3D) with
            attributes:
            - projector: Fitted projection object (PCA, TSNE, etc.) or None for
              custom projection functions and pre-computed coordinates
            - embeddings: Embeddings used for projection (compositions order)
    """
    if n_components not in (2, 3):  # Validate inputs
        raise ValueError(f"{n_components=} must be 2 or 3")

    if show_chem_sys not in ("color", "shape", "color+shape", None):
        raise ValueError(
            f"{show_chem_sys=} must be 'color', 'shape', 'color+shape' or None"
        )
    if n_components == 3 and show_chem_sys in ("shape", "color+shape"):
        raise ValueError(
            f"{show_chem_sys=} needs marker symbols, which ScatterPlot3D lacks. Use "
            "show_chem_sys='color' or n_components=2"
        )
    if n_components == 3 and annotate_points is not None:
        raise ValueError("annotate_points needs n_components=2 (no 3D point labels)")

    compositions, properties = align_series(compositions, properties)
    n_points = len(compositions)
    if n_points == 0:
        raise ValueError("no compositions to cluster")
    # point rows (for annotate_points) keep a Series' index labels
    row_index = compositions.index if isinstance(compositions, pd.Series) else None
    prop_name = None if properties is None else series_name(properties, "property")
    if properties is not None:  # positional from here on, its dtype kept
        properties = pd.Series(pd.Series(properties).array).infer_objects()
        if len(properties) != n_points:
            raise ValueError(
                f"properties must have one value per composition ({n_points}), "
                f"got {len(properties)}"
            )

    scale = {"scheme": color_scale} if isinstance(color_scale, str) else color_scale
    scale = {"scheme": "interpolateViridis", "type": "linear"} | scale
    scale_type = (
        scale["type"]["type"] if isinstance(scale["type"], dict) else scale["type"]
    )
    if scale_type not in ("linear", "log", "arcsinh"):
        raise ValueError(
            f"color scale type {scale['type']!r} must be 'linear', 'log', 'arcsinh' "
            "or a dict like {'type': 'arcsinh', 'threshold': 1}"
        )

    is_method_name = isinstance(projection, str) and projection in _PROJECTION_LABELS
    using_precomputed_coords = not (
        projection is None or isinstance(projection, str) or callable(projection)
    )

    projection_kwargs = projection_kwargs or {}
    embedding_kwargs = embedding_kwargs or {}

    # Numeric properties color points on a continuous scale, others split points
    # into one series per category
    numeric_props: np.ndarray | None = None
    categories: list[str] | None = None
    if properties is not None:
        if is_numeric_dtype(properties) and not is_bool_dtype(properties):
            # Numbers with None/pd.NA gaps (object or nullable dtypes) become NaN
            properties = properties.astype(float)
            numeric_props = properties.to_numpy()
            positive_finite = (numeric_props > 0) & np.isfinite(numeric_props)
            if scale_type == "log" and not positive_finite.any():
                raise ValueError(
                    "Log color scale needs at least one positive finite value in "
                    f"{prop_name=}, got {numeric_props.tolist()}"
                )
        else:
            # one "nan" category for missing values, whichever missing marker
            # (None, NaN, pd.NA) the pandas version stores in object/str columns
            categories = ["nan" if pd.isna(val) else str(val) for val in properties]

    projector: Projector = None
    embeddings: np.ndarray | None = None
    comp_strs = [_formula(comp) for comp in compositions]
    if using_precomputed_coords:
        projected = np.asarray(projection, dtype=float)
        if projected.shape != (n_points, n_components):
            raise ValueError(
                f"pre-computed coordinates must have shape {(n_points, n_components)} "
                f"(one row of n_components per composition), got {projected.shape}"
            )
    else:
        embed_funcs = {"one-hot": one_hot_encode, "magpie": magpie_featurize}
        if callable(embedding_method):
            embeddings = np.asarray(embedding_method(compositions, **embedding_kwargs))
        elif embedding_method is None or isinstance(embedding_method, str):
            if embedding_method not in embed_funcs:
                raise ValueError(
                    f"{embedding_method=} must be 'one-hot', 'magpie', a callable or "
                    "an array of pre-computed embeddings"
                )
            embed_func = embed_funcs[embedding_method]
            embeddings = embed_func(compositions, **embedding_kwargs)
        else:
            embeddings = np.asarray(embedding_method, dtype=float)
            if embeddings.ndim != 2 or len(embeddings) != n_points:
                raise ValueError(
                    f"pre-computed embeddings must have shape ({n_points}, D), got "
                    f"{embeddings.shape}"
                )

        if callable(projection):
            projected = np.asarray(
                projection(embeddings, n_components=n_components, **projection_kwargs)
            )
        elif is_method_name:
            projected, projector = project_vectors(
                embeddings,
                method=projection,
                n_components=n_components,
                **projection_kwargs,
            )
        else:
            raise ValueError(
                f"{projection=} must be in {[*_PROJECTION_LABELS]}, a callable or "
                "an array of pre-computed coordinates"
            )

    proj_name = projection if is_method_name else "coordinates"
    coord_names = [f"{proj_name}{dim}" for dim in range(1, n_components + 1)]
    # built-in methods have standard labels, custom functions their name
    # (pre-computed coordinates and lambdas a generic one)
    method_label = getattr(projection, "__name__", "<lambda>")
    if is_method_name:
        method_label = _PROJECTION_LABELS[projection]
    elif method_label == "<lambda>":
        method_label = "Component"
    axis_labels = [f"{method_label} {dim}" for dim in range(1, n_components + 1)]

    stats_lines: list[str] = []
    if show_projection_stats and not using_precomputed_coords:
        variance_ratios = getattr(projector, "explained_variance_ratio_", None)
        if projection == "pca" and variance_ratios is not None:
            ratios = variance_ratios[:n_components]
            axis_labels = [
                f"{label} ({ratio:.1%}, cumulative {cum_ratio:.1%})"
                for label, ratio, cum_ratio in zip(
                    axis_labels, ratios, np.cumsum(ratios), strict=True
                )
            ]
        elif projector is not None and isinstance(projection, str):
            stat_params = {
                "tsne": ("perplexity", "learning_rate"),
                "umap": ("n_neighbors", "min_dist"),
                "isomap": ("n_neighbors", "metric"),
                "kernel_pca": ("kernel", "gamma"),
            }[projection]
            for param in stat_params:
                # Prefer fitted values (e.g. learning_rate_ for learning_rate="auto")
                value = getattr(projector, f"{param}_", getattr(projector, param))
                stats_lines.append(
                    f"{param} = {value!r}"
                    if isinstance(value, str)
                    else f"{param} = {value:.4g}"
                )

    # Chemical systems for color/shape grouping and point metadata
    chem_systems: list[str] | None = None
    if show_chem_sys is not None:
        # chemical_system is already alphabetically sorted
        chem_systems = [chemical_system(composition_dict(comp)) for comp in comp_strs]
        n_systems = len(set(chem_systems))
        if "shape" in show_chem_sys and n_systems > len(CHEM_SYS_SYMBOLS):
            warnings.warn(
                f"Number of unique chemical systems ({n_systems}) exceeds available "
                f"marker symbols ({len(CHEM_SYS_SYMBOLS)}). Some systems will share a "
                "symbol.",
                UserWarning,
                stacklevel=2,
            )

    if not isinstance(sort, bool | np.bool_):
        raise TypeError(f"sort must be a bool, got {sort!r}")
    plot_order = np.arange(n_points)  # position of each plotted point
    if sort and numeric_props is not None:
        plot_order = np.argsort(numeric_props, kind="stable")

    def finite_or_none(value: Any) -> Any:
        """JSON-safe point values: non-finite floats and missing markers as None."""
        non_finite = isinstance(value, float | np.floating) and not math.isfinite(value)
        if value is pd.NA or non_finite:
            return None
        return value.item() if isinstance(value, np.generic) else value

    def point_metadata(pos: int) -> dict[str, Any]:
        """Tooltip metadata of the point at position pos."""
        meta: dict[str, Any] = {"composition": str(comp_strs[pos])}
        if properties is not None:
            meta[str(prop_name)] = finite_or_none(properties.iloc[pos])
        if chem_systems is not None:
            meta["chem_system"] = chem_systems[pos]
        return meta

    point_labels: dict[int, dict[str, Any]] = {}
    if callable(annotate_points):
        # raw compositions and properties (index label in row.name) plus the
        # projected coordinates
        df_rows = pd.DataFrame({"composition": list(compositions)}, index=row_index)
        if properties is not None:
            df_rows[prop_name] = properties.array
        for dim, name in enumerate(coord_names):
            df_rows[name] = projected[:, dim]
        for pos in range(n_points):
            label = annotate_points(df_rows.iloc[pos])
            if label:
                point_labels[pos] = (
                    {"text": label} if isinstance(label, str) else dict(label)
                )

    # Group points (in plot order) into series by category and/or chemical system
    no_color_prop = categories is None and numeric_props is None
    color_by_system = show_chem_sys == "color" and no_color_prop
    shape_by_system = "shape" in str(show_chem_sys)
    by_system = chem_systems is not None and (shape_by_system or color_by_system)
    groups: dict[tuple[str | None, str | None], list[int]] = {}
    for pos in plot_order:
        category = None if categories is None else categories[pos]
        system = chem_systems[pos] if by_system else None
        groups.setdefault((category, system), []).append(int(pos))
    ordered_systems = sorted(set(chem_systems or []))
    # series colors keyed by category (categorical property) or chemical system
    color_keys: list[str] = []
    if categories is not None:
        color_keys = sorted(set(categories))
    elif show_chem_sys == "color+shape" and properties is None:
        color_keys = ordered_systems
    n_colors = len(CHEM_SYS_COLORS)
    cycled_colors = {
        key: CHEM_SYS_COLORS[idx % n_colors] for idx, key in enumerate(color_keys)
    }
    color_map = cycled_colors | dict(color_discrete_map or {})

    series: list[dict[str, Any]] = []
    for (category, system), positions in sorted(
        groups.items(), key=lambda item: (str(item[0][0]), str(item[0][1]))
    ):
        point_style: dict[str, Any] = {"radius": marker_size / 2}
        if system is not None and shape_by_system:
            symbol_idx = ordered_systems.index(system) % len(CHEM_SYS_SYMBOLS)
            point_style["symbol_type"] = CHEM_SYS_SYMBOLS[symbol_idx]

        axes = "xyz"[:n_components]
        srs: dict[str, Any] = {
            **{axis: projected[positions, dim] for dim, axis in enumerate(axes)},
            "markers": "points",
            "point_style": point_style,
            "metadata": [point_metadata(pos) for pos in positions],
        }
        if label := " · ".join(part for part in (category, system) if part):
            srs["label"] = label
        if (color_key := category or system) in color_map:
            srs["color"] = str(color_map[color_key])
        if numeric_props is not None:
            values = numeric_props[positions]
            if scale_type == "log":
                values = np.where(values > 0, values, np.nan)
            srs["color_values"] = [finite_or_none(val) for val in values.tolist()]
        if point_labels:
            srs["point_label"] = [point_labels.get(pos, {}) for pos in positions]
        series.append(srs)

    axes = {
        f"{axis}_axis": {"label": label}
        for axis, label in zip("xyz", axis_labels, strict=False)
    }
    options: dict[str, Any] = axes | {"show_legend": len(series) > 1}
    if numeric_props is not None:
        options["color_scale"] = scale
    if n_components == 2:
        if numeric_props is not None:
            options["color_bar"] = {"title": prop_name}
        if stats_lines:
            options["annotation"] = "\n".join(stats_lines)
    widget_cls = ClusterScatterPlot if n_components == 2 else ClusterScatterPlot3D
    widget = widget_cls(series=series, **with_defaults(options, kwargs))
    widget.projector = projector
    widget.embeddings = embeddings
    return widget
