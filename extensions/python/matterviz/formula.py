"""Chemical formulas and compositions as plain ``{element: amount}`` dicts.

The parser follows the grammar of MatterViz's ``composition/parse.ts`` (groups,
hydrate dots, coefficients, Unicode sub/superscripts, caret and bracket charges,
D/T as H) so formulas mean the same in Python and the browser. Charges are read
and dropped: compositions here count elements.
"""

from __future__ import annotations

import decimal
import functools
import math
import numbers
import operator
import re
import sys
from collections.abc import Mapping
from typing import Any, NoReturn


ELEMENTS: tuple[str, ...] = tuple(
    "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn "  # ruff: ignore[split-static-string]
    "Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La "
    "Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po "
    "At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg "
    "Cn Nh Fl Mc Lv Ts Og".split()
)
_ELEMENT_SET = frozenset(ELEMENTS)
# Elements by ascending electronegativity (cations first), alphabetical among ties and
# elements without one, as matterviz's TS sort_by_electronegativity orders formulas
ELECTRONEG_ORDER: tuple[str, ...] = tuple(
    "Fr Cs K Rb Ba Ra Na Sr Li Ca Ac La Yb Ce Pm Pr Nd Sm Eu Gd Tb Dy Y Ho Er Tm Lu "  # ruff: ignore[split-static-string]
    "Pu Am Bk Cf Cm Es Fm Hf Lr Md No Th Mg Zr Np Sc U Pa Ta Ti Mn Be Nb Al Tl V Zn "
    "Cr Cd In Ga Fe Co Cu Re Si Tc Ni Ag Sn Hg Po Ge Bi B Sb Te Mo As P At H Ir Os "
    "Pd Rn Ru Pt Rh Pb W Au C Se S Xe I Br Kr N Cl O F Ar Bh Cn Db Ds Fl He Hs Lv Mc "
    "Mt Ne Nh Og Rf Rg Sg Ts".split()
)
_ELECTRONEG_RANK: dict[str, int] = {
    elem: rank for rank, elem in enumerate(ELECTRONEG_ORDER)
}
_ISOTOPES = frozenset(("D", "T"))  # hydrogen: D2O is {H: 2, O: 1}, as in pymatgen

_SUBSCRIPTS = str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789")
_SUPERSCRIPTS = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻", "0123456789+-")
# lowercase exponent only, so Er, Es and Eu after a count stay element symbols
_NUMBER_RE = re.compile(r"(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?", re.ASCII)
_CHARGE = r"[+-]\d(?:\.\d+)?(?!\d)|\d(?:\.\d+)?(?!\d)[+-]?|[+-]"
_CHARGE_RE = re.compile(rf"\^(?:{_CHARGE})|\[(?:{_CHARGE})\]", re.ASCII)
# species keys as matterviz's parse_species_key reads them: Fe, Fe2+, Na+, Fe^2+, Fe[2+]
_SPECIES_CHARGE = r"(?:\d(?:\.\d+)?)?[+-]"
_SPECIES_KEY_RE = re.compile(
    rf"(?P<element>[A-Z][a-z]?)"
    rf"(?:\^?(?P<charge>{_SPECIES_CHARGE})|\[(?P<bracket>{_SPECIES_CHARGE})\])?",
    re.ASCII,
)
# JavaScript's \s, so formulas lose the same characters as in matterviz's TS parser
_JS_WHITESPACE_RE = re.compile(
    r"[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+"
)
# finest ratio resolved when reducing fractional amounts (pymatgen's and matterviz's)
MAX_FORMULA_DENOMINATOR = 10_000
_ELEMENT_RE = re.compile(r"[A-Z][a-z]?")
# rounds the exact binary value, unlike format(amount, ".12g") which ties to even
_TO_PRECISION_12 = decimal.Context(prec=12, rounding=decimal.ROUND_HALF_UP)


def _normalize_unicode(formula: str) -> str:
    """Strip whitespace, map subscript digits to counts, superscript runs to caret
    charges (Fe³⁺ -> Fe^3+), dot look-alikes to the hydrate dot and the minus sign
    to -.
    """
    formula = _JS_WHITESPACE_RE.sub("", formula).translate(_SUBSCRIPTS)
    formula = re.sub(
        r"[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+",
        lambda run: "^" + run[0].translate(_SUPERSCRIPTS),
        formula,
    )
    return re.sub(r"[⋅•∙]", "·", formula).replace("−", "-")  # ruff: ignore[ambiguous-unicode-character-string]


def round_amount(amount: float) -> float:
    """Drop float noise of multiplied fractional counts ((H0.1)3 -> 0.3): 12
    significant digits with ties away from zero, as JavaScript's toPrecision(12).
    """
    amount = float(amount)
    if amount.is_integer():
        return amount
    return float(_TO_PRECISION_12.plus(decimal.Decimal(amount)))


def parse_formula(formula: str) -> dict[str, float]:  # ruff: ignore[too-many-statements]
    """``{element: amount}`` of a formula, summing repeated elements in order of
    first appearance: ``CuSO4·5H2O`` -> ``{Cu: 1, S: 1, O: 9, H: 10}``.

    Raises:
        ValueError: For malformed formulas, unknown symbols or no elements.
    """
    src = _normalize_unicode(formula)
    pos = 0

    def fail(reason: str) -> NoReturn:
        raise ValueError(f"{reason} at position {pos} in formula {formula!r}")

    def read(regex: re.Pattern[str]) -> str | None:
        nonlocal pos
        if match := regex.match(src, pos):
            pos = match.end()
            return match[0]
        return None

    def read_number() -> float | None:
        if pos < len(src) and src[pos] in "0123456789." and (num := read(_NUMBER_RE)):
            return float(num)
        return None

    def read_charge() -> None:
        if pos < len(src) and src[pos] in "^[":
            read(_CHARGE_RE)

    def parse_group(closer: str | None) -> list[tuple[str, float]]:
        nonlocal pos
        tokens: list[tuple[str, float]] = []
        while pos < len(src):
            char = src[pos]
            if char in ")]":
                if char != closer:
                    fail(f"Unbalanced parentheses: unexpected {char!r}")
                pos += 1
                return tokens
            if char in "·*":
                break
            if char in "([":
                pos += 1
                inner = parse_group(")" if char == "(" else "]")
                if not inner:
                    fail("Empty parentheses")
                multiplier = 1 if (num := read_number()) is None else num
                tokens += [(elem, amount * multiplier) for elem, amount in inner]
                continue
            symbol = read(_ELEMENT_RE)
            if symbol is None:
                fail(f"Unexpected character {char!r}")
            symbol = "H" if symbol in _ISOTOPES else symbol
            if symbol not in _ELEMENT_SET:
                fail(f"Invalid element symbol: {symbol}")
            # count and charge in either order: Fe2^3+ or Fe^3+2
            count = read_number()
            read_charge()
            if count is None:
                count = read_number()
            tokens.append((symbol, 1 if count is None else count))
        if closer:
            fail(f"Unbalanced parentheses: missing {closer!r}")
        return tokens

    composition: dict[str, float] = {}
    while pos < len(src):
        if src[pos] in "·*":
            pos += 1
            continue
        coefficient = 1 if (num := read_number()) is None else num
        segment = parse_group(None)
        if not segment:
            fail("Empty formula segment")
        for elem, amount in segment:
            composition[elem] = round_amount(
                composition.get(elem, 0) + round_amount(amount * coefficient)
            )
    if not composition:
        raise ValueError(f"No elements in formula {formula!r}")
    return composition


def parse_species_key(key: str) -> tuple[str, float | None]:
    """``(element, oxidation_state)`` of a species key as matterviz's TS
    ``parse_species_key`` reads it: ``Fe``, ``Fe2+``, ``O2-``, ``Na+``, ``Fe2.5+``,
    ``Fe^2+``, ``Fe[2+]``, ``Fe²⁺`` or an atomic number like ``26``. Sign-first
    ``Fe+2`` is rejected, as in TS.

    Raises:
        ValueError: For anything else, unknown elements included.
    """
    normalized = _normalize_unicode(key)
    is_number = normalized.isascii() and normalized.isdigit()
    if is_number and 1 <= int(normalized) <= len(ELEMENTS):
        return ELEMENTS[int(normalized) - 1], None
    match = _SPECIES_KEY_RE.fullmatch(normalized)
    if not match or match["element"] not in _ELEMENT_SET:
        raise ValueError(f"Invalid species, atomic number or element symbol {key!r}")
    charge = match["charge"] or match["bracket"]
    if charge is None:
        return match["element"], None
    sign = -1 if "-" in charge else 1
    return match["element"], sign * float(charge.strip("+-") or 1)


def is_composition_like(obj: Any) -> bool:
    """Whether ``obj`` is a formula string, an ``{element: amount}`` mapping or a
    pymatgen Composition.
    """
    from matterviz.interop import has_class

    return isinstance(obj, str | Mapping) or has_class(
        obj, "pymatgen.core.composition.Composition"
    )


def species_key(element: str, oxidation_state: float | None) -> str:
    """Canonical species key as pymatgen's ``str(Species)`` and matterviz's TS
    ``format_species_key`` write it: ``Fe``, ``Fe2+``, ``O2-``, ``Na+``, ``Fe2.5+``.
    """
    if oxidation_state is None:
        return element
    # shortest round-trip digits, as JS String(): Fe2.6666666666666665+, not Fe2.66667+
    magnitude = repr(abs(float(oxidation_state))).removesuffix(".0")
    sign = "-" if oxidation_state < 0 else "+"
    return f"{element}{'' if magnitude == '1' else magnitude}{sign}"


def composition_dict(
    obj: Any, *, allow_negative: bool = False, keep_species: bool = False
) -> dict[str, float]:
    """``{element: amount}`` of a formula string, a mapping of element symbols,
    atomic numbers or species (``Fe2+``, pymatgen ``Species``), a pymatgen
    Composition or a structure-like object (see ``matterviz.interop``). Species sum
    into their element unless ``keep_species``, which keys mappings and
    Compositions by canonical species (``species_key``) instead, like TS
    ``parse_species_composition``. Zero amounts are dropped.

    Raises:
        ValueError: For unknown elements, non-finite or (unless ``allow_negative``)
            negative amounts, or no element with a nonzero amount.
        TypeError: For any other type, or mapping amounts that aren't real numbers.
    """
    from matterviz.interop import (
        has_class,
        is_structure_like,
        structure_composition,
        structure_dict,
    )

    if isinstance(obj, str):
        composition = parse_formula(obj)
    elif has_class(obj, "pymatgen.core.composition.Composition") and not keep_species:
        composition = dict(obj.get_el_amt_dict())
    elif is_structure_like(obj):
        composition = structure_composition(structure_dict(obj))
    elif isinstance(obj, Mapping):
        composition = {}
        for key, amount in obj.items():
            if (oxi := getattr(key, "oxi_state", None)) is not None:  # pymatgen
                elem = parse_species_key(key.symbol)[0]
            else:
                is_int = isinstance(key, numbers.Integral) and not isinstance(key, bool)
                elem, oxi = parse_species_key(
                    str(int(key) if is_int else getattr(key, "symbol", key))
                )
            # no coercion of strings or bools, as TS rejects non-number amounts
            if not isinstance(amount, numbers.Real) or isinstance(amount, bool):
                raise TypeError(f"Invalid amount for {key}: {amount!r}")
            out_key = species_key(elem, oxi) if keep_species else elem
            composition[out_key] = composition.get(out_key, 0) + float(amount)
    else:
        raise TypeError(
            "Expected a formula string, mapping, Composition or structure, got "
            f"{type(obj).__name__}"
        )
    if bad := {
        elem: amt
        for elem, amt in composition.items()
        if not math.isfinite(amt) or (amt < 0 and not allow_negative)
    }:
        raise ValueError(f"Amounts must be finite and non-negative, got {bad}")
    # zero amounts are absent elements, as TS parse_composition drops them
    if not (composition := {key: amt for key, amt in composition.items() if amt}):
        raise ValueError(f"No elements with nonzero amounts in {obj!r}")
    return composition


def _format_amount(amount: float, *, show_one: bool) -> str:
    """Integral amounts without decimals (1 dropped unless ``show_one``)."""
    if float(amount).is_integer():
        return "" if amount == 1 and not show_one else str(int(amount))
    return f"{amount:.8g}"


def formula(composition: Mapping[str, float]) -> str:
    """Spaced formula with every amount, e.g. ``Fe2 O3`` or ``Na1 Cl1``."""
    return " ".join(
        f"{elem}{_format_amount(amt, show_one=True)}"
        for elem, amt in composition.items()
    )


def reduced_composition(composition: Mapping[str, float]) -> dict[str, float]:
    """Smallest whole-number composition with the same ratios, as matterviz's
    ``get_reduced_formula``: Fe4 P4 O16 -> Fe P O4, Li0.5 Na0.5 Cl -> Li Na Cl2,
    Fe0.01 O0.99 -> Fe O99. Ratios finer than 1/``MAX_FORMULA_DENOMINATOR`` are
    left as they are; elements with zero amount are dropped.
    """
    entries = [(elem, float(amt)) for elem, amt in composition.items() if amt > 0]
    if not entries:
        return {}
    # scale before summing so finite amounts cannot overflow the total
    max_amount = max(amt for _, amt in entries)
    if math.isinf(max_amount):  # TS's ratios turn NaN and fail every check
        return dict(composition)
    scaled = [amt / max_amount for _, amt in entries]
    # left-to-right sums like JS reduce (Python's sum() compensates since 3.12)
    scaled_total = functools.reduce(operator.add, scaled)
    amounts = [amt / scaled_total for amt in scaled]
    tol = 1 / MAX_FORMULA_DENOMINATOR
    # rounding error of two divisions and an n-term sum, kept apart from tol
    arithmetic_tol = 4 * sys.float_info.epsilon * len(amounts)
    if any(amt < tol - arithmetic_tol for amt in amounts):
        return dict(composition)

    def float_gcd(val_a: float, val_b: float) -> float:
        if val_a < val_b:
            val_a, val_b = val_b, val_a
        while val_b > 0:
            remainder = math.fmod(val_a, val_b)
            if remainder <= tol + arithmetic_tol:
                return val_b
            val_a, val_b = val_b, remainder
        return val_a

    unit = functools.reduce(float_gcd, amounts)
    # round half away from zero like JS Math.round on positive numbers
    int_amounts = [math.floor(amt / unit + 0.5) for amt in amounts]
    if not all(1 <= val <= 2**53 - 1 for val in int_amounts):
        return dict(composition)
    total, int_total = functools.reduce(operator.add, amounts), sum(int_amounts)
    if not all(
        abs(amt / total - int_amt / int_total) < tol
        for amt, int_amt in zip(amounts, int_amounts, strict=True)
    ):
        return dict(composition)
    divisor = math.gcd(*int_amounts)
    return {
        elem: int_amt / divisor
        for (elem, _), int_amt in zip(entries, int_amounts, strict=True)
    }


def reduced_formula(composition: Mapping[str, float]) -> str:
    """Compact reduced formula in electronegativity order, e.g. ``Fe2O3`` from
    ``O6 Fe4``, so equal compositions give equal formulas whatever their order.
    Elements without a positive amount are left out, as in matterviz's formulas.
    """
    reduced = reduced_composition(composition)
    return "".join(
        f"{elem}{_format_amount(reduced[elem], show_one=False)}"
        for elem in sorted(reduced, key=_ELECTRONEG_RANK.__getitem__)
        if reduced[elem] > 0
    )


def fractional_composition(composition: Mapping[str, float]) -> dict[str, float]:
    """Amounts normalized to sum to 1 (Fe2 O3 -> Fe0.4 O0.6).

    Raises:
        ValueError: If the amounts sum to 0.
    """
    if not (total := math.fsum(composition.values())):
        raise ValueError(f"Cannot normalize a composition summing to 0: {composition}")
    return {elem: amt / total for elem, amt in composition.items()}


def chemical_system(composition: Mapping[str, float] | str) -> str:
    """Alphabetically sorted elements joined by dashes, e.g. ``Fe-O``, of a mapping's
    keys (zero amounts included) or a formula string's elements.
    """
    elements = (
        composition_dict(composition) if isinstance(composition, str) else composition
    )
    return "-".join(sorted(map(str, elements)))


# === HTML markup ===
# A port of matterviz's TS scan_formula (composition/formula-markup.ts), so formulas
# render the same in Python and the browser; tests/files/formula_html_vectors.json holds
# TS's output.
_MARKUP_NUM = r"\d+(?:\.\d+|/\d+)?|\.\d+"
_MARKUP_SIGN = "[+\\-−]"  # ruff: ignore[ambiguous-unicode-character-string]
_MARKUP_VAR = "[xyzδn]"
_MARKUP_TERM = rf"(?:{_MARKUP_NUM})?{_MARKUP_VAR}|{_MARKUP_NUM}"
# a parenthesized stoichiometric expression has an operator, unlike a group:
# (1-x) vs (OH)
_MARKUP_PAREN_EXPR = rf"\((?:{_MARKUP_TERM})(?:{_MARKUP_SIGN}(?:{_MARKUP_TERM}))+\)"
_MARKUP_COUNT = rf"(?:{_MARKUP_NUM})(?:{_MARKUP_SIGN}(?:{_MARKUP_NUM})?{_MARKUP_VAR})*"
_MARKUP_SEPARATORS = "·⋅•∙*"
# what may follow a bare variable count (Lix|Co, (OH)x|·): no letter, so labels (Hex_A3)
# and words (Taxi) keep their x
_AFTER_VAR = rf"(?=[A-Z(\[{{)\]}}{_MARKUP_SEPARATORS}]|\Z)"
_AFTER_VAR_RE = re.compile(_AFTER_VAR)
# a count (2H2O), hydrate count (CuSO4·5H2O) or reaction coefficient (->2H2O) of whole
# formula units stays full size; TS finds them with a lookbehind Python can't express
_COEFF_RE = re.compile(rf"{_MARKUP_NUM}|{_MARKUP_PAREN_EXPR}", re.ASCII)
_COEFF_CONTEXT_RE = re.compile(rf"(?:[{_MARKUP_SEPARATORS}]\s*|->|→)\Z")
_MARKUP_TOKEN_RE = re.compile(
    rf"\^(?P<caret>{_MARKUP_SIGN}\d+|\d+{_MARKUP_SIGN}?|{_MARKUP_SIGN})"
    rf"|(?P<sub>{_MARKUP_COUNT}|{_MARKUP_PAREN_EXPR}|(?<=[)\]}}]){_MARKUP_VAR}{_AFTER_VAR})"
    rf"|(?P<sup>{_MARKUP_SIGN}(?:\d+|\Z))"
    r"|(?P<element>[A-Z][a-z]*)"
    rf"|(?P<other>{_MARKUP_SIGN}|\.(?!\d)|\^|[)\]}}{_MARKUP_SEPARATORS}]"
    rf"|[^A-Z\d.^+\-−)\]}}{_MARKUP_SEPARATORS}]+)",  # ruff: ignore[ambiguous-unicode-character-string]
    re.ASCII,
)
_MARKUP_SYMBOLS = _ELEMENT_SET | _ISOTOPES


def _markup_tokens(formula: str) -> list[tuple[str, str]]:
    """``(kind, text)`` runs of a formula, kind being ``text``, ``sub`` or ``sup``."""
    tokens: list[tuple[str, str]] = []

    def add_text(text: str) -> None:
        if tokens and tokens[-1][0] == "text":
            tokens[-1] = ("text", tokens[-1][1] + text)
        else:
            tokens.append(("text", text))

    pos, after_word = 0, False
    while pos < len(formula):
        coeff = (
            pos == 0 or _COEFF_CONTEXT_RE.search(formula, 0, pos)
        ) and _COEFF_RE.match(formula, pos)
        if coeff:
            add_text(coeff[0])
            pos, after_word = coeff.end(), False
            continue
        match = _MARKUP_TOKEN_RE.match(formula, pos)
        if match is None:  # every character matches some branch, as in TS
            raise AssertionError(f"unmatched {formula[pos]!r} in {formula!r}")
        groups = match.groupdict()
        was_after_word = after_word
        other = groups["other"]
        after_word = other is not None and re.search(r"[A-Za-z]\Z", other) is not None
        if groups["sup"] and was_after_word and tokens and tokens[-1][0] == "text":
            add_text(groups["sup"])  # an entry id (mp-1234), not a charge
        elif groups["caret"] is not None:
            tokens.append(("sup", groups["caret"]))
        elif groups["sub"] is not None:
            tokens.append(("sub", groups["sub"]))
        elif groups["sup"] is not None:
            tokens.append(("sup", groups["sup"]))
        elif element := groups["element"]:
            # a variable count fused onto its symbol (Lix, Tx) is split off, unless the
            # run is a real symbol (Dy, Sn) or a word goes on (Hex_A3)
            symbol = element[:-1]
            fused_var = (
                element not in _MARKUP_SYMBOLS
                and element[-1] in "xyzδn"
                and symbol in _MARKUP_SYMBOLS
                and _AFTER_VAR_RE.match(formula, match.end()) is not None
            )
            if fused_var:
                add_text(symbol)
                tokens.append(("sub", element[-1]))
            else:
                add_text(element)
        else:
            add_text(other)
        pos = match.end()
    return tokens


def _escape_text(text: str) -> str:
    """Escape what HTML text content needs (& and <); > stays, as in 2H2+O2->2H2O."""
    return text.replace("&", "&amp;").replace("<", "&lt;")


def _formula_part_html(formula: str) -> str:
    """One formula as HTML; lone elements and ions without a caret stay plain (Li+)."""
    compound = bool(re.search(r"\d", formula, re.ASCII)) or (
        len(re.findall(r"[A-Z]", formula)) >= 2
    )
    if not compound and "^" not in formula:
        return _escape_text(formula)
    return "".join(
        _escape_text(text)
        if kind == "text"
        else f"<{kind}>{_escape_text(text)}</{kind}>"
        for kind, text in _markup_tokens(formula)
    )


def formula_html(formula: str) -> str:
    """Formula as HTML with ``<sub>`` counts and ``<sup>`` charges, as matterviz's TS
    ``format_formula_html`` renders it: ``TiO2`` -> ``TiO<sub>2</sub>``, ``SO4^2-`` ->
    ``SO<sub>4</sub><sup>2-</sup>``, ``CuSO4·5H2O`` keeps its hydrate count full size.
    Multi-phase labels (``La2NiO4 + NiO``) format each phase. ``&`` and ``<`` are
    escaped, so any string is safe to embed as HTML text.
    """
    return "".join(
        part if idx % 2 else _formula_part_html(part)
        for idx, part in enumerate(re.split(r"(\s+\+\s+)", formula))
    )
