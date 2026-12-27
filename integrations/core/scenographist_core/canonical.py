"""The canonical JSON and digests of shared/export/take-publication.ts, written again in Python."""
import hashlib
import json
from decimal import Decimal

from . import Refused


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def _number(value):
    """A number as JavaScript prints it: 1e-7, 0.000001 and 100, never 1e-07 or 100.0."""
    value = float(value)
    if value != value or value in (float("inf"), float("-inf")):
        raise Refused("The file holds a number that is not finite.")
    if value == 0:
        return "0"
    sign, digits, exponent = Decimal(repr(abs(value))).as_tuple()
    text = "".join(map(str, digits)).lstrip("0")
    stripped = text.rstrip("0")
    exponent += len(text) - len(stripped)
    text, count = stripped, len(stripped)
    point = count + exponent
    if count <= point <= 21:
        out = text + "0" * (point - count)
    elif 0 < point <= 21:
        out = f"{text[:point]}.{text[point:]}"
    elif -6 < point <= 0:
        out = "0." + "0" * -point + text
    else:
        out = text[0] + ("." + text[1:] if count > 1 else "") + f"e{'+' if point > 0 else '-'}{abs(point - 1)}"
    return ("-" if value < 0 else "") + out


def canonical_json(value):
    if value is None or isinstance(value, (bool, str)):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (int, float)):
        return _number(value)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(map(canonical_json, value)) + "]"
    # JavaScript sorts names by UTF-16 code unit.
    names = sorted(value, key=lambda name: name.encode("utf-16-be", "surrogatepass"))
    return "{" + ",".join(f"{json.dumps(n, ensure_ascii=False)}:{canonical_json(value[n])}" for n in names) + "}"


def digest_of(value):
    try:
        return sha256(canonical_json(value).encode("utf-8"))
    except UnicodeEncodeError:
        raise Refused("The file holds text that is not valid Unicode.") from None


def read_json(data, where):
    """Strict JSON: a name given twice would hide the first value, so it is refused."""
    def pairs(items):
        out = dict(items)
        if len(out) != len(items):
            raise ValueError("a name appears twice")
        return out

    def constant(name):
        raise ValueError(f"{name} is not a JSON number")

    try:
        return json.loads(data.decode("utf-8"), object_pairs_hook=pairs, parse_constant=constant)
    except (ValueError, RecursionError) as error:
        raise Refused(f"{where} is not readable JSON: {error}.") from None
