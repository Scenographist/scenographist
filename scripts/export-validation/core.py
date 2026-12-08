"""Small test harness: failed positive cases and escaped mutations fail the job."""
import importlib.metadata
import json
from pathlib import Path


def require(ok, message):
    if not ok:
        raise AssertionError(message)


def near(actual, expected, tolerance=1e-6):
    require(len(actual) == len(expected) and all(abs(a-b) <= tolerance for a,b in zip(actual,expected)),
            f"{actual} != {expected} (tolerance {tolerance})")


def load(path):
    # Reject non-standard NaN/Infinity and duplicate keys, both accepted by default CPython JSON.
    def pairs(entries):
        result = {}
        for key, value in entries:
            require(key not in result, f"duplicate JSON key {key}")
            result[key] = value
        return result
    def invalid(value):
        raise ValueError(f"nonfinite JSON {value}")
    return json.loads(Path(path).read_text(), object_pairs_hook=pairs, parse_constant=invalid)


class Suite:
    def __init__(self):
        self.results = []

    def run(self, name, fn, rejects=False):
        try:
            detail = fn()
        except Exception as error:
            if not rejects:
                self.results.append({"name": name, "pass": False, "error": f"{type(error).__name__}: {error}"})
            else:
                # Callers arrange valid fixtures first; mutations must fail an explicit assertion/parser.
                require(isinstance(error, (AssertionError, ValueError)), f"Unexpected mutation harness error: {error}")
                self.results.append({"name": name, "pass": True, "rejected": str(error)})
        else:
            self.results.append({"name": name, "pass": not rejects, "detail": detail,
                                 **({"error": "corrupt fixture escaped"} if rejects else {})})
        print(("PASS " if self.results[-1]["pass"] else "FAIL ") + name)

    def report(self, path):
        packages = ["pypdf", "jsonschema", "usd-core", "pygltflib", "ezdxf"]
        result = {"parsers": {p: importlib.metadata.version(p) for p in packages}, "cases": self.results}
        Path(path).write_text(json.dumps(result, indent=2) + "\n")
        return all(r["pass"] for r in self.results)
