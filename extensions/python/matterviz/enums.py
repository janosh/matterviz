"""Enums for element counting and color schemes."""

from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING


if TYPE_CHECKING:
    from typing import Self


class LabelEnum(StrEnum):
    """StrEnum with a display label, given as a (value, label) tuple. Members pickle
    as plain strings.
    """

    def __new__(cls, val: str, label: str) -> Self:
        """Create a member from a value and a label."""
        member = str.__new__(cls, val)
        member._value_ = val
        member.__dict__["label"] = label
        return member

    def __reduce_ex__(self, proto: object) -> tuple[type, tuple[str]]:
        """Pickle as a plain string, so unpickling survives renamed or moved enums."""
        return str, (self.value,)

    def __repr__(self) -> str:
        """The member's label."""
        return self.label

    @property
    def label(self) -> str:
        """Display label of the member."""
        return self.__dict__["label"]


class ElemCountMode(StrEnum):
    """Mode of counting elements in compositions (see count_elements)."""

    composition = "composition"
    fractional_composition = "fractional_composition"
    reduced_composition = "reduced_composition"
    occurrence = "occurrence"
