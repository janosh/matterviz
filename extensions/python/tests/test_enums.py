"""Tests for matterviz enums."""

from __future__ import annotations

import pickle

import pytest

from matterviz.enums import LabelEnum


class DummyEnum(LabelEnum):
    """Test enum with labels."""

    TEST1 = "test1", "Test Label 1"
    TEST2 = "test2", "Test Label 2"


def test_label_enum() -> None:
    """LabelEnums equal their value, repr as their read-only label, pickle as str."""
    assert DummyEnum.TEST1 == "test1"
    assert repr(DummyEnum.TEST1) == DummyEnum.TEST1.label == "Test Label 1"
    with pytest.raises(AttributeError):
        DummyEnum.TEST1.label = "New Label"  # ty: ignore[invalid-assignment]
    unpickled = pickle.loads(pickle.dumps(DummyEnum.TEST2))  # noqa: S301
    assert type(unpickled) is str
    assert unpickled == DummyEnum.TEST2 == "test2"
