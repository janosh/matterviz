"""Tests for TrajectoryWidget rendering and notebook integration."""

from __future__ import annotations

import copy
import json
from typing import TYPE_CHECKING
from unittest.mock import Mock

import numpy as np
import pytest
import traitlets as tl

from matterviz.notebook import create_widget
from matterviz.widgets import TrajectoryWidget
from tests.conftest import cubic_structure
from tests.widgets.conftest import decode_envelope


if TYPE_CHECKING:
    from typing import Any


def _fe2_frames(n_frames: int) -> list[dict[str, Any]]:
    """Cubic Fe2 structures whose lattice grows by 0.1 A per frame."""
    return [
        cubic_structure(3.0 + idx * 0.1, ["Fe"] * 2, [[0, 0, 0], [0.5] * 3])
        for idx in range(n_frames)
    ]


# Defined here, not in tests/widgets/conftest.py: pytest 9.1 binds conftest fixtures
# to the first Dir node collected for their directory, so they go missing when CLI
# args revisit tests/widgets after another directory, e.g.
# `pytest tests/widgets/a.py tests/b.py tests/widgets/c.py`.
@pytest.fixture
def multi_frame_trajectory(fe3co4_disordered: dict[str, Any]) -> dict[str, Any]:
    """Five-frame trajectory dict of the same disordered structure."""
    frames = [
        {
            "structure": fe3co4_disordered,
            "step": idx,
            "metadata": {"step": idx},
        }
        for idx in range(5)
    ]
    return {"frames": frames}


@pytest.mark.parametrize("binary", [True, False])
def test_current_step_idx_in_range_of_frames(
    multi_frame_trajectory: dict[str, Any], binary: bool
) -> None:
    """Python steps beyond the frames raise; frontend ones clamp."""
    traj = _fe2_frames(5) if binary else multi_frame_trajectory  # envelope or JSON
    widget = TrajectoryWidget(trajectory=traj, current_step_idx=4)
    assert widget.current_step_idx == 4
    for bad in (5, -1):
        with pytest.raises(tl.TraitError, match=rf"current_step_idx={bad} .*0 to 4"):
            widget.current_step_idx = bad
    with pytest.raises(tl.TraitError, match="current_step_idx=5"):
        TrajectoryWidget(trajectory=traj, current_step_idx=5)

    widget.comm = Mock(kernel=Mock())  # frontend updates race data updates
    widget.set_state({"current_step_idx": 9})
    assert widget.current_step_idx == 4
    echoed = widget.comm.send.call_args.kwargs["data"]
    assert echoed["state"] == {"current_step_idx": 4}
    widget.comm = None

    def assign_batch() -> None:
        """A shorter trajectory and a step beyond it, in one batch."""
        with widget.hold_trait_notifications():
            widget.trajectory = _fe2_frames(2)
            widget.current_step_idx = 3

    with pytest.raises(tl.TraitError, match="current_step_idx=3"):
        assign_batch()
    assert widget.current_step_idx == 4
    assert widget.trajectory == TrajectoryWidget(trajectory=traj).trajectory

    widget.trajectory = _fe2_frames(2)
    assert widget.current_step_idx == 1
    widget.trajectory = None  # frames unknown (e.g. loaded from data_url)
    widget.current_step_idx = 7
    assert widget.current_step_idx == 7


@pytest.mark.parametrize("input_format", ["dict", "list", "tuple", "structure"])
def test_widget_trajectory_updates(
    multi_frame_trajectory: dict[str, Any],
    fe3co4_disordered: dict[str, Any],
    input_format: str,
) -> None:
    """Widget must handle trajectory updates correctly."""
    widget = TrajectoryWidget()
    assert widget.trajectory is None
    assert widget.current_step_idx == 0

    widget.trajectory = multi_frame_trajectory
    assert widget.trajectory == json.loads(json.dumps(multi_frame_trajectory))

    widget.current_step_idx = 2
    # a shorter trajectory clamps the step to its last frame
    updated_structure = fe3co4_disordered | {"properties": {"energy": -1.5}}
    new_trajectory = {
        "frames": [updated_structure, updated_structure],
        "metadata": {"temperature": np.int64(300)},
    }
    widget.trajectory = {
        "dict": new_trajectory,
        "list": new_trajectory["frames"],
        "tuple": tuple(new_trajectory["frames"]),
        "structure": updated_structure,
    }[input_format]
    expected_structure = json.loads(json.dumps(updated_structure))
    assert widget.trajectory == {
        "frames": [
            {
                "structure": expected_structure,
                "step": step_idx,
                "metadata": {"energy": -1.5},
            }
            for step_idx in range(1 if input_format == "structure" else 2)
        ],
        "metadata": {"temperature": 300} if input_format == "dict" else {},
    }
    json.dumps(widget.get_state()["trajectory"])
    assert new_trajectory["frames"][0] is updated_structure
    assert isinstance(new_trajectory["metadata"]["temperature"], np.int64)
    last_step = 0 if input_format == "structure" else 1
    assert widget.current_step_idx == last_step
    widget.trajectory = None  # frame count unknown: the step stays
    assert widget.trajectory is None
    assert widget.current_step_idx == last_step
    with pytest.raises(tl.TraitError, match="Unsupported trajectory type"):
        widget.trajectory = "invalid trajectory"
    assert widget.trajectory is None


def test_widget_complete_lifecycle(
    multi_frame_trajectory: dict[str, Any], fe3co4_disordered: dict[str, Any]
) -> None:
    """Trait defaults, non-default construction and state restoration."""
    widget = TrajectoryWidget(trajectory=multi_frame_trajectory)
    assert widget.widget_type == "trajectory"
    # None keeps the component default (e.g. controls pinned for trajectories)
    defaults = dict(
        current_step_idx=0,
        layout="auto",
        display_mode=None,
        plot_type=None,
        distribution_property=None,
        show_controls=None,
        data_inspector_open=None,
        atom_type_mapping=None,
    )
    assert {key: getattr(widget, key) for key in defaults} == defaults

    options = dict(
        style="width: 800px; height: 600px",
        show_controls=False,
        layout="horizontal",
        display_mode="structure",
        plot_type="distribution",
        distribution_property="energy",
    )
    widget = TrajectoryWidget(trajectory=multi_frame_trajectory, **options)
    assert widget.trajectory == json.loads(json.dumps(multi_frame_trajectory))
    assert widget.current_step_idx == 0
    assert {key: getattr(widget, key) for key in options} == options

    widget.current_step_idx = 2
    widget.set_trait("trajectory", {"frames": [fe3co4_disordered] * 10})
    expected_structure = json.loads(json.dumps(fe3co4_disordered))
    frame_structs = [frame["structure"] for frame in widget.trajectory["frames"]]
    assert frame_structs == [expected_structure] * 10
    state = {
        key: getattr(widget, key)
        for key in ("trajectory", "current_step_idx", *options)
    }
    restored_widget = TrajectoryWidget(**state)
    assert {key: getattr(restored_widget, key) for key in state} == state

    # atom_type_mapping (LAMMPS type -> element) syncs with JSON string keys,
    # rejects non-dicts
    widget = TrajectoryWidget(data_url="https://example.com/dump.lammpstrj")
    widget.atom_type_mapping = {1: "Si", np.int64(2): "O"}
    assert widget.to_dict()["atom_type_mapping"] == {"1": "Si", "2": "O"}
    with pytest.raises(tl.TraitError, match="'atom_type_mapping' trait"):
        TrajectoryWidget(atom_type_mapping=["Si", "O"])


@pytest.mark.parametrize(
    ("trajectory_input", "expected_properties", "is_binary"),
    [
        ([{"structure": "struct1", "energy": -1.23}], {"energy": -1.23}, True),
        # Arbitrary tensor metadata stays JSON.
        (
            [
                {
                    "structure": "struct1",
                    "other_tensor": [[0.1, 0, 0], [0, 0.1, 0], [0, 0, 0.1]],
                    "temp": 300,
                    "step": 5,
                }
            ],
            {
                "other_tensor": [[0.1, 0, 0], [0, 0.1, 0], [0, 0, 0.1]],
                "temp": 300,
                "step": 5,
            },
            False,
        ),
        (
            [
                {"structure": "struct1", "step": 10, "density": 3.0},
                {"structure": "struct2", "step": 20, "density": 3.1},
            ],
            {"steps": 10, "density": 3.0},  # user steps: matterviz's x axis
            True,
        ),
        # a scalar named like a reserved array ('lattice') stays JSON
        (
            [{"structure": "struct1", "lattice": 3.0}],
            {"lattice": 3.0},
            False,
        ),
    ],
)
def test_trajectory_widget_property_extraction(
    trajectory_input: list[dict[str, Any]],
    expected_properties: dict[str, Any],
    is_binary: bool,
) -> None:
    """Numeric frame properties become binary scalars over steps or indices."""
    structures = _fe2_frames(len(trajectory_input))
    trajectory_with_structures = [
        {**item, "structure": structures[idx]}
        for idx, item in enumerate(trajectory_input)
    ]
    traj = TrajectoryWidget(trajectory=trajectory_with_structures).trajectory
    n_frames = len(trajectory_input)
    if is_binary:
        arrays = decode_envelope(traj)
        assert arrays["positions"].shape == (n_frames, 2, 3)
        first_frame = {key: arrays[key][0] for key in expected_properties}
        assert first_frame == expected_properties
        assert set(arrays) == {"positions", "numbers", "lattice", *expected_properties}
        return
    assert set(traj) == {"frames", "metadata"}
    steps = [item.get("step", idx) for idx, item in enumerate(trajectory_input)]
    assert [frame["step"] for frame in traj["frames"]] == steps
    assert traj["frames"][0]["metadata"] == expected_properties


def test_trajectory_widget_frame_properties_and_ase_results() -> None:
    """Structure and ASE properties become per-frame and per-atom data."""
    velocities = np.arange(6.0).reshape(2, 3)
    structures: list[dict[str, Any]] = [
        struct
        | {
            "sites": [
                site | {"properties": {"velocity": vec}}
                for site, vec in zip(struct["sites"], velocities.tolist(), strict=True)
            ],
            "properties": {"temperature": 300.0 + idx, "density": 3.0},
        }
        for idx, struct in enumerate(_fe2_frames(2))
    ]
    widget = create_widget(structures)
    assert isinstance(widget, TrajectoryWidget)
    arrays = decode_envelope(widget.trajectory)
    assert arrays["temperature"].tolist() == [300, 301]
    assert arrays["density"].tolist() == [3, 3]
    np.testing.assert_array_equal(arrays["velocity"], [velocities] * 2)
    assert structures[0]["properties"]["temperature"] == 300

    ase = pytest.importorskip("ase")
    from ase.calculators.singlepoint import SinglePointCalculator

    atoms_frames = []
    for idx, struct in enumerate(structures):
        atoms = ase.Atoms(
            "Fe2",
            positions=[site["xyz"] for site in struct["sites"]],
            cell=struct["lattice"]["matrix"],
            pbc=True,
            info={"temperature": 300.0 + idx},
        )
        forces = velocities * idx
        atoms.calc = SinglePointCalculator(atoms, energy=-1.0 - idx, forces=forces)
        atoms_frames.append(atoms)
    arrays = decode_envelope(TrajectoryWidget(trajectory=atoms_frames).trajectory)
    assert arrays["temperature"].tolist() == [300, 301]
    assert arrays["energy"].tolist() == [-1, -2]
    np.testing.assert_array_equal(arrays["force"], [velocities * 0, velocities])
    assert arrays["force_max"].tolist() == [0, np.linalg.norm(velocities[1])]


@pytest.mark.parametrize("extra", [{}, {"stress": np.ones(6), "frame_stress": 42}])
def test_partial_or_conflicting_stress_stays_json(extra: dict[str, Any]) -> None:
    """Keep missing stresses and user-defined channels intact."""
    site = {"species": [{"element": "H", "occu": 1}], "xyz": [0, 0, 0]}
    atoms = {"sites": [site], "properties": {}}
    widget = TrajectoryWidget()
    widget.set_trait(
        "trajectory",
        [{"structure": atoms, "stress": [1] * 6}, {"structure": atoms, **extra}],
    )
    frames = widget.trajectory["frames"]
    assert frames[0]["metadata"]["stress"] == [1] * 6
    metadata = frames[1].get("metadata", {})
    assert metadata.keys() == extra.keys()
    for key, value in extra.items():
        np.testing.assert_array_equal(metadata[key], value)


@pytest.mark.parametrize("n_frames", [0, 1, 3])
def test_trajectory_widget_structure_sequence(n_frames: int) -> None:
    """Structure lists sync as binary frames; empty ones raise."""
    structures = _fe2_frames(n_frames)
    if not n_frames:
        for empty in (structures, {"frames": []}):
            with pytest.raises(tl.TraitError, match="at least one frame"):
                TrajectoryWidget(trajectory=empty)
        return
    widget = TrajectoryWidget(trajectory=structures)

    arrays = decode_envelope(widget.trajectory)
    expected_pos = [[site["xyz"] for site in struct["sites"]] for struct in structures]
    np.testing.assert_allclose(arrays["positions"], expected_pos, rtol=0, atol=1e-6)
    assert arrays["numbers"].tolist() == [26, 26]
    expected_cells = [struct["lattice"]["matrix"] for struct in structures]
    # one shared [3, 3] cell when all frames agree, else [n_frames, 3, 3]
    expected_cells = expected_cells[0] if n_frames == 1 else expected_cells
    np.testing.assert_array_equal(arrays["lattice"], expected_cells)
    assert widget.trajectory["pbc"] == [True] * 3


_CUBIC = {"matrix": [[4, 0, 0], [0, 4, 0], [0, 0, 4]]}
_ANGLES = ("alpha", "beta", "gamma")
_SI = {"element": "Si", "occu": 1.0}


@pytest.mark.parametrize(
    ("lattice_input", "species", "expected_species", "coord_key"),
    [
        (_CUBIC, ["Si"], [_SI], "abc"),  # bare symbols become {element, occu}
        (
            dict(a=4.0, b=5.0, c=6.0, alpha=80.0, beta=85.0, gamma=95.0),
            [{"element": "Si"}],
            [_SI],
            "xyz",
        ),
        (_CUBIC, [{**_SI, "occu": 0.5}, {"element": "Ge", "occu": 0.5}], None, "xyz"),
    ],
)
def test_trajectory_widget_completes_only_non_derivable_fields(
    lattice_input: dict[str, Any],
    species: list[Any],
    expected_species: list[dict[str, Any]] | None,
    coord_key: str,
) -> None:
    """Dict frames gain required fields and serialize NumPy values as JSON numbers."""
    coords = [0.25, 0.5, 0.75]
    structure = {
        "lattice": lattice_input,
        "sites": [{"species": species, coord_key: coords}],
    }
    steps = ({"step": 500}, {}, {"step": 2.5}, {"step": np.int64(3000)})
    frames = [{"structure": structure, **step} for step in steps]
    frames[0]["metadata"] = {"forces": np.zeros((1, 3)), "force_max": 0.5}
    widget = TrajectoryWidget(
        trajectory={"frames": frames, "metadata": {"temperature": np.int64(300)}}
    )
    assert [f["step"] for f in widget.trajectory["frames"]] == [500, 1, 2.5, 3000]
    exported = json.loads(json.dumps(widget.to_dict()))["trajectory"]
    assert exported["metadata"]["temperature"] == 300
    assert exported["frames"][3]["step"] == 3000
    # per-atom forces move to the sites; an explicit force_max is kept
    assert exported["frames"][0]["metadata"] == {"force_max": 0.5, "force_norm": 0.0}
    frame = widget.trajectory["frames"][0]
    lattice = frame["structure"]["lattice"]
    assert set(lattice) == {"matrix", *lattice_input}  # no a/b/c/.../volume/pbc added
    if "matrix" not in lattice_input:  # pymatgen's from_parameters: c along z
        vec_a, vec_b, vec_c = matrix = np.array(lattice["matrix"])
        lengths = np.linalg.norm(matrix, axis=1)  # measured errors: <= 1 f64 ulp
        np.testing.assert_allclose(lengths, [4, 5, 6], rtol=1e-15, atol=0)
        cosines = [vec_b @ vec_c / 30, vec_a @ vec_c / 24, vec_a @ vec_b / 20]
        expected = np.cos(np.radians([lattice_input[key] for key in _ANGLES]))
        np.testing.assert_allclose(cosines, expected, rtol=0, atol=1e-15)
        assert vec_a[1] == vec_c[0] == vec_c[1] == 0  # a in the xz plane
        assert vec_a[0] > 0 < vec_c[2]
        assert np.linalg.det(matrix) > 0  # right-handed
    assert frame["structure"]["sites"] == [
        {
            "species": expected_species or species,
            coord_key: coords,
            "label": "Si1",
            "properties": {"force": [0.0, 0.0, 0.0]},
        }
    ]
    assert widget.trajectory["frames"][1]["structure"]["sites"][0]["properties"] == {}


@pytest.mark.parametrize(
    "properties",
    [
        pytest.param({}, id="no-metadata"),
        {"energy": -1.23, "forces": [[0.0, 0.3, 0.4], [0.0, 0.0, 0.0]]},
        {"temperature": 300, "pressure": 1.0},
    ],
)
@pytest.mark.parametrize("as_pymatgen", [False, True])
def test_trajectory_widget_with_structure_metadata(
    properties: dict[str, Any], as_pymatgen: bool
) -> None:
    """Structure properties become frame metadata, forces site vectors."""
    structure: Any = _fe2_frames(1)[0] | {"properties": properties}
    if as_pymatgen:
        from pymatgen.core import Structure

        structure = Structure.from_dict(structure)
        assert structure.properties == properties

    arrays = decode_envelope(TrajectoryWidget(trajectory=structure).trajectory)
    scalars = {key: arr.tolist() for key, arr in arrays.items() if arr.ndim == 1}
    scalars.pop("numbers")
    if "forces" in properties:
        assert scalars == {
            "energy": [-1.23],
            "force_max": [pytest.approx(0.5, rel=1e-15)],
            "force_norm": [pytest.approx(0.5 / np.sqrt(2), rel=1e-15)],
        }
        # float32 vectors: within 1 float32 ulp of the float64 input
        np.testing.assert_allclose(
            arrays["force"][0], properties["forces"], rtol=1.2e-7, atol=0
        )
    else:
        assert scalars == {key: [val] for key, val in properties.items()}


def test_trajectory_widget_normalization_regressions(
    fe3co4_disordered: dict[str, Any],
) -> None:
    """Forces normalize to site lists with stats; bad forces raise."""
    forces = np.array([[1.0, 0.0, 0.0], [0.0, 2.0, 0.0]])
    frames = [{"structure": fe3co4_disordered, "forces": forces, "energy": -1.5}]
    widget = TrajectoryWidget(trajectory=frames, layout="horizontal")

    (frame,) = widget.trajectory["frames"]
    assert frame["metadata"] == {
        "energy": -1.5,
        "force_max": 2.0,
        "force_norm": pytest.approx(np.sqrt(2.5), rel=1e-15),
    }
    site_forces = [site["properties"]["force"] for site in frame["structure"]["sites"]]
    assert site_forces == [[1.0, 0.0, 0.0], [0.0, 2.0, 0.0]]
    for bad_frame, match in (
        ({"force": [0.1, 0.2, 0.3]}, r"frame 0 'force' must be per-atom.*\(3,\)"),
        ({"forces": forces, "force": forces}, "both 'force' and 'forces'"),
    ):
        with pytest.raises(tl.TraitError, match=match):
            TrajectoryWidget(trajectory=[{"structure": fe3co4_disordered, **bad_frame}])
    # a frames dict takes structure objects too, and frames lacking one raise
    obj_frames = {"frames": [{"structure": fe3co4_disordered, "energy": -1.5}]}
    (obj_frame,) = TrajectoryWidget(trajectory=obj_frames).trajectory["frames"]
    assert obj_frame["structure"] == fe3co4_disordered
    with pytest.raises(
        tl.TraitError, match=r"frame 0 must be .* 'structure' key, got \['energy'\]"
    ):
        TrajectoryWidget(trajectory={"frames": [{"energy": -1.5}]})
    # bare structure dicts are frames too, schema errors left to the renderer
    bare = TrajectoryWidget(trajectory={"frames": [{"sites": [], "lattice": {}}]})
    assert bare.trajectory["frames"][0]["structure"] == {"sites": [], "lattice": {}}
    json.dumps(widget.trajectory)  # round-trips as standard JSON
    # layout used to be filtered from to_dict() by _EXCLUDED_TRAITS, so headless
    # to_img/to_html exports silently ignored it
    assert widget.to_dict().get("layout") == "horizontal"

    # normalization must not mutate the caller's structure dicts (a shallow
    # lattice copy used to leak setdefault/assignments into the input)
    struct_dict = copy.deepcopy(fe3co4_disordered)
    struct_dict["lattice"].pop("pbc", None)
    lattice_before = {**struct_dict["lattice"]}
    TrajectoryWidget(trajectory={"frames": [{"structure": struct_dict}]})
    assert struct_dict["lattice"] == lattice_before
    sites_before = json.dumps(struct_dict["sites"])
    TrajectoryWidget(
        trajectory={
            "frames": [{"structure": struct_dict, "metadata": {"forces": forces}}]
        }
    )
    assert json.dumps(struct_dict["sites"]) == sites_before


@pytest.mark.parametrize("displacement", [False, True])
def test_pymatgen_trajectory(displacement: bool) -> None:
    """Pymatgen Trajectories sync as binary, or as_dict() when binary can't."""
    pytest.importorskip("pymatgen")
    from pymatgen.core import Lattice, Molecule, Structure
    from pymatgen.core.trajectory import Trajectory

    frac = np.array([[[0.1, 0.2, 0.95]], [[0.15, 0.2, 1.02]], [[0.2, 0.25, 1.1]]])
    lattices = np.array([np.eye(3) * (4 + 0.1 * idx) for idx in range(3)])
    forces = np.array([[[0, 0, 300]], [[0, 4, 0]], [[0, 0, 0]]], dtype=np.float16)
    frame_props = [
        {"energy": -1.0 - idx, "forces": force} for idx, force in enumerate(forces)
    ]
    traj = Trajectory(
        ["Si"],
        frac,
        lattice=lattices,
        constant_lattice=False,
        frame_properties=frame_props,
        time_step=np.float64(0.5),
    )
    if displacement:
        traj.to_displacements()
    coords = traj.coords.copy()
    payload = TrajectoryWidget(trajectory=traj).trajectory
    # read from the arrays: traj[idx] would convert displacements in place
    assert traj.coords_are_displacement is displacement
    np.testing.assert_array_equal(traj.coords, coords)
    assert json.loads(json.dumps(payload["time_step"])) == {"value": 0.5, "unit": "fs"}
    arrays = decode_envelope(payload)
    np.testing.assert_array_equal(arrays["lattice"], lattices)
    assert arrays["energy"].tolist() == [-1.0, -2.0, -3.0]
    np.testing.assert_array_equal(arrays["force"], forces)
    assert arrays["force_max"].tolist() == arrays["force_norm"].tolist() == [300, 4, 0]
    expected = np.einsum("fai,fij->faj", frac, lattices).astype(np.float32)
    np.testing.assert_array_equal(arrays["positions"], expected)  # not wrapped
    traj.frame_properties = [None, {"energy": -2.0}, {}]
    np.testing.assert_array_equal(
        decode_envelope(TrajectoryWidget(trajectory=traj).trajectory)["energy"],
        [np.nan, -2.0, np.nan],
    )

    widget = TrajectoryWidget(trajectory=traj.as_dict(), current_step_idx=2)
    assert widget.trajectory["@class"] == "Trajectory"
    np.testing.assert_array_equal(widget.trajectory["coords"], traj.coords)
    with pytest.raises(tl.TraitError, match=r"current_step_idx=3 .*0 to 2"):
        widget.current_step_idx = 3
    ions = Structure(Lattice.cubic(4), ["Fe2+", "O2-"], [[0, 0, 0], [0.5] * 3])
    ion_traj = Trajectory.from_structures([ions, ions])
    synced = TrajectoryWidget(trajectory=ion_traj).trajectory
    assert synced["@class"] == "Trajectory"
    assert synced["species"][0]["oxidation_state"] == 2

    water = [
        Molecule(["O", "H", "H"], [[0, 0, 0], [0.96, 0, 0], [-0.24, 0.93 + y_off, 0]])
        for y_off in (0, 0.01)
    ]
    payload = TrajectoryWidget(trajectory=Trajectory.from_molecules(water)).trajectory
    assert "pbc" not in payload
    arrays = decode_envelope(payload)
    assert "lattice" not in arrays
    assert arrays["numbers"].tolist() == [8, 1, 1]
    expected = np.array([mol.cart_coords for mol in water], dtype=np.float32)
    np.testing.assert_array_equal(arrays["positions"], expected)
    no_base = Trajectory(["Si"], frac, lattice=lattices[0])
    no_base.coords_are_displacement, no_base.base_positions = True, None
    with pytest.raises(tl.TraitError, match="needs base_positions"):
        TrajectoryWidget(trajectory=no_base)
