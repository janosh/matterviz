"""Tests for TrajectoryWidget rendering and notebook integration."""

from __future__ import annotations

import json
import warnings
from typing import Any

import ase
import numpy as np
import pytest
import traitlets as tl
from ase.calculators.lj import LennardJones
from ase.calculators.singlepoint import SinglePointCalculator
from pymatgen.core import Lattice, Molecule, Structure
from pymatgen.core.trajectory import Trajectory
from pymatgen.io.ase import AseAtomsAdaptor

from matterviz.notebook import create_widget
from matterviz.widgets import TrajectoryWidget
from matterviz.widgets import trajectory as trajectory_module
from tests.conftest import cubic_structure
from tests.widgets.conftest import decode_envelope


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


@pytest.mark.parametrize(
    "input_format", ["dict", "dict_tuple", "list", "tuple", "structure"]
)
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

    # steps sync as set: the viewer clamps them to its frames and reports the one shown
    widget.current_step_idx = 2**53 - 1
    with pytest.raises(tl.TraitError, match="should not be less than 0"):
        widget.current_step_idx = -1
    updated_structure = fe3co4_disordered | {"properties": {"energy": -1.5}}
    new_trajectory = {
        "frames": [updated_structure, updated_structure],
        "metadata": {"temperature": np.int64(300)},
    }
    widget.trajectory = {
        "dict": new_trajectory,
        # a frames tuple in a dict converts like a frames list (it raised)
        "dict_tuple": new_trajectory | {"frames": tuple(new_trajectory["frames"])},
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
        "metadata": {"temperature": 300} if "dict" in input_format else {},
    }
    json.dumps(widget.get_state()["trajectory"])
    assert new_trajectory["frames"][0] is updated_structure
    assert isinstance(new_trajectory["metadata"]["temperature"], np.int64)
    widget.trajectory = None
    assert widget.trajectory is None
    assert widget.current_step_idx == 2**53 - 1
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
        pane_layout=None,
        display_mode=None,
        plot_type=None,
        distribution_property=None,
        show_controls=None,
        data_inspector_open=None,
        atom_type_mapping=None,
    )
    assert {key: getattr(widget, key) for key in defaults} == defaults

    options: dict[str, Any] = dict(
        css="width: 800px; height: 600px",
        show_controls=False,
        pane_layout="horizontal",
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
    with pytest.raises(tl.TraitError, match="atom_type_mapping: expected object"):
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
    assert "masses" not in arrays  # standard ones

    for atoms in atoms_frames:
        atoms.set_masses([57, 56])
    arrays = decode_envelope(TrajectoryWidget(trajectory=atoms_frames).trajectory)
    assert arrays["masses"].tolist() == [57, 56]


@pytest.mark.parametrize(
    ("case", "from_arrays"),
    [
        ("plain", True),
        ("momenta", True),
        ("at rest", True),
        ("tags", True),
        ("molecule", True),
        ("boxed molecule", True),
        ("slab", True),
        ("changing cell", True),
        ("info", True),
        ("stale", True),
        ("initial_magmoms", False),
        ("initial_charges", False),
        ("masses", False),
        ("nan momenta", False),
        ("spin", False),
        ("text info", False),
        ("other species", False),
        ("other order", False),
        ("other pbc", False),
        ("cell on some", False),
    ],
)
def test_ase_arrays_sync_as_structure_dicts_do(
    case: str, from_arrays: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Frames read from ASE arrays give the payload that structure dicts give, and
    frames the arrays can't describe fall through to those.
    """
    rng = np.random.default_rng(0)
    frames = []
    for idx in range(3):
        atoms = ase.Atoms("LiOMn", positions=rng.random((3, 3)) * 9 - 2)
        if case != "molecule":
            atoms.set_cell([[4, 0.5, 0], [0, 5, 0], [1, 0, 6]])
            atoms.pbc = {"boxed molecule": False, "slab": [1, 1, 0]}.get(case, True)
        last = idx == 2
        if case == "changing cell":
            atoms.cell *= 1 + idx / 50
        elif case in ("momenta", "at rest"):
            atoms.set_momenta(rng.random((3, 3)) * (case == "momenta"))
        elif case == "nan momenta":
            atoms.set_momenta([[1, 2, 3], [np.nan] * 3, [4, 5, 6]])
        elif case == "info":
            atoms.info.update(step=idx * 10, temperature=300.5, energy=-99)
        elif case in ("tags", "initial_magmoms", "initial_charges", "masses", "spin"):
            atoms.set_array(case, np.array([1, 2, 3]))
        elif case == "text info":
            atoms.info["label"] = "x"
        elif case == "other species" and last:
            atoms.numbers[0] = 11
        elif case == "other order" and last:
            atoms.numbers[:] = atoms.numbers[::-1].copy()
        elif case == "other pbc" and last:
            atoms.pbc = [True, True, False]
        elif case == "cell on some" and last:
            atoms.pbc, atoms.cell = False, None
        results = {
            "energy": -idx,
            "forces": rng.random((3, 3)),
            "stress": rng.random(6),
        }
        atoms.calc = SinglePointCalculator(atoms, **results)
        if case == "stale":
            atoms.positions += 1
        frames.append({"structure": atoms, "pressure": idx} if idx % 2 else atoms)

    def payload() -> tuple[Any, list[str]]:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            synced = TrajectoryWidget(trajectory=frames).trajectory
        return synced, [str(warning.message) for warning in caught]

    from_ase = trajectory_module._ase_envelope(frames, {})
    assert (from_ase is not None) == from_arrays
    with_arrays = payload()
    monkeypatch.setattr(trajectory_module, "_ase_envelope", lambda *_: None)
    assert with_arrays == payload()
    assert len(with_arrays[1]) == (case == "stale")


@pytest.mark.parametrize("as_dict", [False, True])
@pytest.mark.parametrize("shared", [False, True])
def test_stale_ase_results_are_left_out(shared: bool, as_dict: bool) -> None:
    """Frames whose calculator holds results of other atoms (shared between frames or
    moved since) lose them, with one warning per trajectory.
    """
    lj_calc = LennardJones()
    frames = []
    for dist in (1.1, 1.2, 1.3):
        atoms = ase.Atoms("H2", positions=[[0, 0, 0], [0, 0, dist]])
        atoms.calc = lj_calc if shared else LennardJones()
        atoms.get_potential_energy()
        frames.append(atoms)
    last_energy = frames[-1].calc.results["energy"]
    if not shared:
        frames[0].positions[1, 2] = 1.5

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        payload = TrajectoryWidget(
            trajectory={"frames": [{"structure": atoms} for atoms in frames]}
            if as_dict
            else frames
        ).trajectory
    n_stale = 2 if shared else 1
    (warning,) = caught
    assert f"of {n_stale} of 3 trajectory frames" in str(warning.message)
    metadata = [frame.get("metadata", {}) for frame in payload["frames"]]
    has_energy = ["energy" in props for props in metadata]
    assert has_energy == [False] * n_stale + [True] * (3 - n_stale)
    assert metadata[-1]["energy"] == last_energy


def test_pymatgen_structures_keep_their_ase_results() -> None:
    """Structures converted from ASE atoms carry their calculator's results."""
    atoms = ase.Atoms("Fe", cell=[3, 3, 3], pbc=True)
    atoms.calc = SinglePointCalculator(atoms, energy=-1.5)
    structure = AseAtomsAdaptor.get_structure(atoms)
    arrays = decode_envelope(TrajectoryWidget(trajectory=[structure]).trajectory)
    assert arrays["energy"].tolist() == [-1.5]


def test_frame_dict_properties_reach_metadata() -> None:
    """Other keys of frame dicts, structure properties and calculator results join the
    metadata MatterViz reads, which wins where both name a property.
    """
    atoms = ase.Atoms("H", info={"temperature": 300})
    atoms.set_array("side", np.array(["film"], dtype=object))
    atoms.calc = SinglePointCalculator(atoms, energy=-1.5)
    frame = {"structure": atoms, "step": 5, "pressure": 2, "charge": 1}
    frame["metadata"] = {"charge": 0}
    (synced,) = TrajectoryWidget(trajectory={"frames": [frame]}).trajectory["frames"]
    assert synced["step"] == 5
    assert synced["metadata"] == {
        "temperature": 300,
        "energy": -1.5,
        "pressure": 2,
        "charge": 0,
    }
    assert synced["structure"]["sites"][0]["properties"] == {"side": "film"}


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


@pytest.mark.parametrize(
    "species", [["Si"], [{"element": "Si", "occu": 0.5}, {"element": "Ge"}]]
)
def test_trajectory_widget_dict_frames_pass_through(species: list[Any]) -> None:
    """Dict frames sync with pbc and xyz filled in, NumPy values as JSON: MatterViz
    fills species, labels and steps and moves per-atom forces to the sites.
    """
    site = {"species": species, "abc": [0.25, 0.5, 0.75]}
    structure = {"lattice": {"matrix": np.eye(3) * 4}, "sites": [site]}
    steps = ({"step": 500}, {}, {"step": np.int64(3000)})
    frames: list[Any] = [{"structure": structure, **step} for step in steps]
    frames[0]["metadata"] = {"forces": np.zeros((1, 3)), "force_max": 0.5}
    frames.append(structure)  # a bare structure among frame dicts (it raised)
    widget = TrajectoryWidget(
        trajectory={"frames": frames, "metadata": {"temperature": np.int64(300)}}
    )
    exported = json.loads(json.dumps(widget.to_dict()))["trajectory"]
    assert exported["metadata"] == {"temperature": 300}
    assert [frame.get("step") for frame in exported["frames"]] == [
        500,
        None,
        3000,
        None,
    ]
    assert exported["frames"][0]["metadata"] == {
        "forces": [[0.0, 0.0, 0.0]],
        "force_max": 0.5,
    }
    for frame in exported["frames"]:
        assert frame["structure"] == {
            "lattice": {"matrix": (np.eye(3) * 4).tolist(), "pbc": [True] * 3},
            "sites": [site | {"xyz": [1, 2, 3]}],
        }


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
    """Structure properties become frame metadata, forces a vector channel."""
    structure: Any = _fe2_frames(1)[0] | {"properties": properties}
    if as_pymatgen:
        structure = Structure.from_dict(structure)
        assert structure.properties == properties

    arrays = decode_envelope(TrajectoryWidget(trajectory=structure).trajectory)
    scalars = {key: arr.tolist() for key, arr in arrays.items() if arr.ndim == 1}
    scalars.pop("numbers")
    if "forces" in properties:
        assert scalars == {"energy": [-1.23]}  # MatterViz adds the force stats
        # float32 vectors: within 1 float32 ulp of the float64 input
        np.testing.assert_allclose(
            arrays["force"][0], properties["forces"], rtol=1.2e-7, atol=0
        )
    else:
        assert scalars == {key: [val] for key, val in properties.items()}


def test_trajectory_widget_forces_pass_through(
    fe3co4_disordered: dict[str, Any],
) -> None:
    """Frame forces sync as JSON metadata (MatterViz moves them to the sites)."""
    forces = np.array([[1.0, 0.0, 0.0], [0.0, 2.0, 0.0]])
    frames = [{"structure": fe3co4_disordered, "forces": forces, "energy": -1.5}]
    widget = TrajectoryWidget(trajectory=frames, pane_layout="horizontal")
    exported = json.loads(json.dumps(widget.to_dict()))["trajectory"]
    (frame,) = exported["frames"]
    assert frame["metadata"] == {"forces": forces.tolist(), "energy": -1.5}


@pytest.mark.parametrize("displacement", [False, True])
def test_pymatgen_trajectory(displacement: bool) -> None:
    """Pymatgen Trajectories sync as binary, or as_dict() when binary can't."""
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
    assert set(arrays) == {"positions", "numbers"}  # no lattice
    assert arrays["numbers"].tolist() == [8, 1, 1]
    expected = np.array([mol.cart_coords for mol in water], dtype=np.float32)
    np.testing.assert_array_equal(arrays["positions"], expected)
    no_base = Trajectory(["Si"], frac, lattice=lattices[0])
    no_base.coords_are_displacement, no_base.base_positions = True, None
    with pytest.raises(tl.TraitError, match="needs base_positions"):
        TrajectoryWidget(trajectory=no_base)
