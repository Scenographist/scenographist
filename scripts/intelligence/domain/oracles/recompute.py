"""Work out every expected value of an audio, simulation or interop receipt from the receipt alone (#592, #619, #620).

  python3 -I recompute.py RECEIPT.json [RECEIPT.json ...]

Only a measurement's `inputs`, `quantity` and (audio) `sampleRate` are read, never its id, so a constant that the
receipt leaves out is a failure that names the case and the missing input. Nothing here comes from the product or
from the JavaScript references: time uses exact fractions, walks use exact entry times, the filter uses the analogue
prototype and colour solves for the white point again. A case whose expected value is a definition (an error of zero,
a ratio of one) is counted apart, because there is nothing to work out. This checks arithmetic. It does not run the
product, a browser, a loudspeaker or a GPU.
"""
import json, math, struct, sys
from fractions import Fraction as F


class Inputs(dict):
    def __missing__(self, key):
        raise LookupError(f"input {key!r} is not in the receipt")


class Definition(Exception):
    """The expected value is a definition, given here."""
    def __init__(self, value): self.value = value


vec = lambda text: [float(v) for v in text.split(",")]
exact = lambda v: F(str(v))
dot = lambda a, b: sum(x * y for x, y in zip(a, b))
cross = lambda a, b: [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
unit = lambda a: [x / math.sqrt(dot(a, a)) for x in a]
f32 = lambda v: struct.unpack("<f", struct.pack("<f", v))[0]
sample_of = lambda tick, tps, rate: math.floor(F(tick) * rate / tps)
tick_of = lambda sample, tps, rate: math.ceil(F(sample) * tps / rate)


# --- Sound ------------------------------------------------------------------
def pan_gains(pan):
    angle = (min(1.0, max(-1.0, pan)) + 1) * math.pi / 4 if pan == pan else math.pi / 4
    return {"left": math.cos(angle), "right": math.sin(angle)}
def distance_gain(i, distance):
    ref, far = i["refDistanceM"], i["maxDistanceM"]
    return ref / (ref + i["rolloff"] * (min(max(distance, ref), far) - ref))
def heard(i, listener=None):
    """Pan, gain and channel gains of `source` for a listener. The rule that turns direction into pan is an input."""
    forward, up = vec(i["forward"]), vec(i["up"])
    rel = [a - b for a, b in zip(vec(i["source"]), vec(listener or i["listener"]))]
    side, ahead = dot(rel, cross(forward, up)), dot(rel, forward)
    azimuth = math.atan2(side, ahead) if math.hypot(side, ahead) > 1e-9 else 0.0
    laws = {"sine": math.sin(azimuth), "angle": math.asin(max(-1.0, min(1.0, math.sin(azimuth)))) / (math.pi / 2)}
    pan, gain = laws[i["panLaw"]], distance_gain(i, math.sqrt(dot(rel, rel)))
    return {"pan": pan, "gain": gain, **{k: v * gain for k, v in pan_gains(pan).items()}}
def pairs(text): return [tuple(F(v) for v in p.split(":")) for p in text.split()]
def envelope(nodes, tick):
    if tick <= nodes[0][0]: return nodes[0][1]
    for (t0, g0), (t1, g1) in zip(nodes, nodes[1:]):
        if t0 <= tick <= t1: return g0 + (g1 - g0) * (tick - t0) / (t1 - t0)
    return nodes[-1][1]
def ramp(i):
    t0, t1 = exact(i["startTime"]), exact(i["startTime"]) + ramp_length(i)
    return envelope([(t0, exact(i["from"])), (t1, exact(i["to"]))], exact(i["time"]))
def ramp_length(i): return max(exact(i["seconds"]), F(1, 100))  # the product promises at least 10 ms
def rendered(i, rate):
    """Every sample that is not silent, with both channels. Gains are read at the start of each block."""
    start, out = sample_of(i["cueTick"], i["ticksPerSecond"], rate), {}
    for at, amplitude in pairs(i["impulses"]):
        n = start + int(at)
        if n >= i["frames"]: continue
        block = n // i["blockSize"] * i["blockSize"]
        h = heard(i, i["listenerThen"] if block >= i["listenerFromSample"] else i["listener"])
        level = float(amplitude) * 10 ** (i["gainDb"] / 20)
        old = out.get(n, {"left": 0, "right": 0}); out[n] = {c: old[c] + level * h[c] for c in old}
    return {n: v for n, v in out.items() if v["left"] or v["right"]}
def late(i, rate):
    if i["head"] < i["cue"]: return f"at_cue+{i['cue'] - i['head']}"
    played = sample_of(i["head"], i["ticksPerSecond"], rate) - sample_of(i["cue"], i["ticksPerSecond"], rate)
    return "skip" if played >= i["frames"] else f"now@{played}"
def refuses(i):
    if not (i["from"] < 0 or i["to"] < 0): raise ValueError("nothing to refuse")
    return "threw: RangeError"
def side(pan): return "centre" if abs(pan) < 1e-9 else "right" if pan > 0 else "left"
def ambient(i):
    if i["placement"] != "ambient" or not i["start"] + i["offset"] < i["frames"] or i["offset"] >= i["impulseSamples"]: raise ValueError("not an ambient impulse inside the render")
    return f32(i["amplitude"] * 10 ** (i["gainDb"] / 20) * math.cos(math.pi / 4))
def response(i, hz):
    """|H| of the second-order low-pass 1 / (s^2 + s/Q + 1) through the bilinear transform."""
    if hz * 2 == i["fs"]: return 0.0
    s = 1j * math.tan(math.pi * hz / i["fs"]) / math.tan(math.pi * i["fc"] / i["fs"])
    return abs(1 / (s * s + s / i["q"] + 1))
def spectral_energy(i, points=1 << 16): return sum(response(i, i["fs"] * (k + .5) / points / 2) ** 2 for k in range(points)) / points
def first_tick(i, rate):
    tick = tick_of(i["sample"], i["ticksPerSecond"], rate); back = lambda t: sample_of(t, i["ticksPerSecond"], rate)
    return {"round-trip": "identity" if back(tick) == i["sample"] else "drift", "first-tick": "first" if back(tick - 1) == i["sample"] - 1 else "late"}[i["asks"]]
def lands(i):
    on = [(F(i["tick"]) * r / i["ticksPerSecond"]).denominator == 1 for r in (map(int, i["rates"].split(",")) if "rates" in i else [i["rate"]])]
    return ("all-exact" if all(on) else "some-inexact") if "rates" in i else ("exact" if on[0] else "inexact")
def axis_map(text, p): return [(-1 if t[0] == "-" else 1) * p["xyz".index(t[-1])] for t in text.split(",")]
def handedness(i):
    columns = [axis_map(i["to"], e) for e in ([1, 0, 0], [0, 1, 0], [0, 0, 1])]
    return dot(columns[0], cross(columns[1], columns[2]))
def position(i):
    p = [i["x"], i["y"], i["z"]]
    return dict(zip("xyz", axis_map("x,-z,y", p) if i["to"] == "mvr" else p))[i["axis"]]


# --- Pictures ---------------------------------------------------------------
def camera(i):
    at = vec(i["cameraAt"]); ahead = unit([b - a for a, b in zip(at, vec(i["cameraTo"]))]); right = unit(cross(ahead, [0, 1, 0]))
    return at, ahead, right, cross(right, ahead), i["height"] / 2 / math.tan(math.radians(i["verticalFovDeg"]) / 2)
def project(i, p):
    at, ahead, right, up, focal = camera(i); d = [a - b for a, b in zip(p, at)]; depth = dot(d, ahead)
    return None if depth < i["near"] else {"x": i["width"] / 2 + focal * dot(d, right) / depth, "y": i["height"] / 2 - focal * dot(d, up) / depth, "depth": depth}
def in_view(i, x, y, depth):
    at, ahead, right, up, _ = camera(i); return project(i, [a + x * r + y * u + depth * f for a, r, u, f in zip(at, right, up, ahead)])
def covers(i, text):
    x0, x1, y0, y1, depth = vec(text); a, b = in_view(i, x0, y1, depth), in_view(i, x1, y0, depth)
    return lambda px, py: a["x"] <= px + .5 <= b["x"] and a["y"] <= py + .5 <= b["y"]
def pixels(i):
    hit = covers(i, f"{i['x0']},{i['x1']},{i['y0']},{i['y1']},{i['depth']}")
    return sum(hit(x, y) for x in range(i["width"]) for y in range(i["height"]))
def cracks(i):
    hits = [covers(i, s) for s in i["surfaces"].split()]; span = range(i["pixelsFrom"], i["pixelsBefore"])
    return sum(not any(h(x, y) for h in hits) for x in span for y in span)
def nearest(i):
    x, y = map(int, i["pixel"].split(",")); order = ["i1", "i0"] if i["order"] == "far-first" else ["i0", "i1"]
    return min((vec(i[k])[4], order.index(k), k) for k in order if covers(i, i[k])(x, y))[2]
def edge_share(i): return 1 - (exact(i["edgePx"]) - i["pixel"])  # the part of the pixel right of the edge
def stratified(i):
    n = math.isqrt(i["samples"]); share = edge_share(i)
    if (share * n).denominator != 1: raise ValueError("the edge is not between strata")
    return float(share) * i["surface"] + (1 - float(share)) * i["background"]
def floor_point(i):
    at, ahead, right, up, focal = camera(i); x, y = i["px"] - i["width"] / 2, i["height"] / 2 - i["py"]
    ray = [f * focal + r * x + u * y for f, r, u in zip(ahead, right, up)]; k = (i["floorY"] - at[1]) / ray[1]
    return [a + k * d for a, d in zip(at, ray)]
def lambert(i):
    to = [a - b for a, b in zip(vec(i["light"]), floor_point(i))]; d2 = dot(to, to)
    light = i["albedo"] * i["exposure"] * (i["ambient"] + i["intensityCd"] * max(0, to[1]) / d2 ** 1.5 / math.pi)
    if not math.isclose(light, i["reference"], rel_tol=1e-12): raise ValueError(f"the reference radiance is {light}, not {i['reference']}")
    raise Definition(1)
def decode(v): return v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4
def encode(v): v = min(1, max(0, v)); return math.floor(255 * (12.92 * v if v <= .0031308 else 1.055 * v ** (1 / 2.4) - .055) + .5)
def cie(i):
    """x, y and Y of an sRGB colour, from the Rec.709 primaries and D65, by Gaussian elimination in fractions."""
    xyz = lambda x, y: [F(x) / F(y), F(1), (1 - F(x) - F(y)) / F(y)]
    white = xyz("0.3127", "0.329"); prim = [xyz("0.64", "0.33"), xyz("0.3", "0.6"), xyz("0.15", "0.06")]
    rows = [[p[r] for p in prim] + [white[r]] for r in range(3)]
    for c in range(3):
        rows[c] = [v / rows[c][c] for v in rows[c]]
        for r in range(3):
            if r != c: rows[r] = [a - rows[r][c] * b for a, b in zip(rows[r], rows[c])]
    light = [decode(i[k] / 255) * float(rows[n][3]) for n, k in enumerate("rgb")]
    X, Y, Z = (sum(float(p[r]) * v for p, v in zip(prim, light)) for r in range(3)); total = X + Y + Z
    return {"x": X / total if total else .3127, "y": Y / total if total else .329, "Y": 100 * Y}


# --- Movement ---------------------------------------------------------------
def advance(method, x, v, w2, h):
    if method == "explicit-euler": return x + h * v, v - h * w2 * x
    if method == "semi-implicit-euler": v -= h * w2 * x; return x + h * v, v
    if method != "rk4": raise ValueError(method)
    # On a linear system RK4 is the Taylor series of the exact answer up to the fourth power.
    q = w2 * h * h; even, odd = 1 - q / 2 + q * q / 24, h * (1 - q / 6)
    return even * x + odd * v, even * v - w2 * odd * x
def swing(i, steps, h):
    x, v = i["x0"], i["v0"]
    for _ in range(steps): x, v = advance(i["method"], x, v, i["omega"] ** 2, h)
    return x, v
def order(i):
    w, t = i["omega"], i["T"]; x0, v0 = i["x0"], i["v0"]
    true = x0 * math.cos(w * t) + v0 / w * math.sin(w * t), v0 * math.cos(w * t) - x0 * w * math.sin(w * t)
    miss = lambda n: (lambda s: math.hypot(s[0] - true[0], (s[1] - true[1]) / w))(swing(i, n, t / n))
    return round(math.log2(miss(i["n"]) / miss(2 * i["n"])))
def energy(i):
    w2, h = i["omega"] ** 2, i["dt"]
    of = lambda x, v: v * v / 2 + w2 * x * x / 2 - (w2 * h * x * v / 2 if i["energy"] == "modified" else 0)
    return of(*swing(i, i["n"], h)) / of(i["x0"], i["v0"])
def solids(text):
    out = []
    for item in text.split():
        shape, at, size = item.split(":"); c, s = [F(v) for v in at.split(",")], [F(v) for v in size.split(",")]
        out.append({"shape": shape, "lo": [a - b / 2 for a, b in zip(c, s)], "hi": [a + b / 2 for a, b in zip(c, s)]})
    return out
def top(s, x, z):
    """The surface under a point, held at the solid's edge outside it. A wedge rises along +Z."""
    if s["shape"] == "box": return s["hi"][1]
    share = (min(max(z, s["lo"][2]), s["hi"][2]) - s["lo"][2]) / (s["hi"][2] - s["lo"][2]); return s["lo"][1] + share * (s["hi"][1] - s["lo"][1])
def walk(i):
    """Exact walk of a square footprint: every moment it enters or leaves a solid, and what it then stands on. None when refused."""
    x, y, z = (F(v) for v in i["from"].split(",")); dx, dz = exact(i["dx"]) / i["steps"], exact(i["dz"]) / i["steps"]; r, up, tall = exact(i["radius"]), exact(i["stepHeight"]), exact(i["height"]); world = solids(i["solids"])
    inside = lambda s, px, pz: s["lo"][0] - r < px < s["hi"][0] + r and s["lo"][2] - r < pz < s["hi"][2] + r
    for _ in range(i["steps"]):
        times = {F(0), F(1)}
        for s in world:
            for p, d, k in ((x, dx, 0), (z, dz, 2)):
                if d: times |= {t for t in ((s["lo"][k] - r - p) / d, (s["hi"][k] + r - p) / d) if 0 < t < 1}
        times = sorted(times)
        for a, b in zip(times, times[1:]):
            mid = (a + b) / 2; under = [s for s in world if inside(s, x + dx * mid, z + dz * mid) and s["lo"][1] < y + tall]
            if any(top(s, x + dx * a, z + dz * a) - y > up for s in under): return None
            y = max([F(0)] + [top(s, x + dx * b, z + dz * b) for s in under])
        x, z = x + dx, z + dz
        y = max([F(0)] + [top(s, x, z) for s in world if inside(s, x, z)])
    return y
def ground(i):
    if "surfaceOf" in i: return top(solids(i["surfaceOf"])[0], exact(i["x"]), exact(i["z"]))
    height = walk(i)
    if height is None: raise ValueError("the walk is refused")
    return height


def define(value, *needs):
    def rule(i, _):
        for k in needs: i[k]
        raise Definition(value)
    return rule
RULES = {
    "time.ticks-per-second": define(705_600_000), "sync.time-base": define(705_600_000),
    "time.tick-to-sample": lambda i, r: sample_of(i["tick"], i["ticksPerSecond"], r),
    "time.sample-to-tick": lambda i, r: tick_of(i["sample"], i["ticksPerSecond"], r),
    "time.buffer-offset": lambda i, r: max(0, sample_of(i["head"], i["ticksPerSecond"], r) - sample_of(i["cue"], i["ticksPerSecond"], r)),
    "time.late-decode": late, "time.tick-to-frame": lambda i, _: math.floor(F(i["tick"]) * F(i["framesPerSecond"]) / i["ticksPerSecond"]),
    "gain.ramp-length": lambda i, _: ramp_length(i), "gain.ramp": lambda i, _: ramp(i), "guard.refusal": lambda i, _: refuses(i),
    "gain.envelope": lambda i, _: envelope(pairs(i["nodes"]), i["tick"]), "gain.db": lambda i, _: 10 ** (i["db"] / 20),
    "spatial.distance-gain": lambda i, _: distance_gain(i, i["distanceM"]) if "distanceM" in i else heard(i)["gain"],
    "spatial.pan-left": lambda i, _: pan_gains(float(i["pan"]))["left"] if "pan" in i else heard(i)["left"],
    "spatial.pan-right": lambda i, _: pan_gains(float(i["pan"]))["right"] if "pan" in i else heard(i)["right"],
    "spatial.pan-power": define(1, "pan"), "spatial.pan-position": lambda i, _: heard(i)["pan"],
    "render.onset": lambda i, r: min(rendered(i, r)), "render.nonzero-count": lambda i, r: len(rendered(i, r)),
    "render.amplitude": lambda i, r: f32(rendered(i, r)[i["sample"]][i["channel"]]),  # samples are 32-bit
    "signal.phase": lambda i, r: math.remainder(-math.tau * i["frequencyHz"] * i["delaySamples"] / r, math.tau),
    "signal.amplitude": lambda i, _: i["amplitude"] * 10 ** (i["gainDb"] / 20) * heard(i)[i["channel"]],
    "sync.common-grid": lambda i, _: math.gcd(*map(int, i["rates"].split(","))),
    "sync.sample": lambda i, _: sample_of(i["tick"], i["ticksPerSecond"], i["rate"]), "sync.bracket": define("bracketed", "tick", "ticksPerSecond", "rate"),
    "sync.exact-landing": lambda i, _: lands(i), "sync.round-trip": lambda i, _: first_tick(i, i["rate"]),
    "dsp.ir-amplitude": lambda i, _: ambient(i), "dsp.ir-stray-energy": define(0, "start", "offset", "amplitude", "frames"),
    "dsp.linearity": define(0, "a", "b", "offset", "start", "frames"), "dsp.shift-invariance": define(0, "start", "offset", "amplitude", "shift", "frames"),
    "filter.magnitude": lambda i, _: response(i, i["atHz"]), "filter.ir-sum": lambda i, _: response(i, 0), "filter.parseval": lambda i, _: spectral_energy(i),
    "filter.stable": lambda i, _: "stable" if i["q"] > 0 and 0 < i["fc"] < i["fs"] / 2 else "unstable",
    "coord.handedness": lambda i, _: handedness(i), "coord.position": lambda i, _: position(i), "coord.pan-invariance": lambda i, _: heard(i)["pan"],
    "coord.gain-invariance": lambda i, _: heard(i)["gain"], "coord.channel-gain": lambda i, _: heard(i)[i["channel"]], "coord.side": lambda i, _: side(heard(i)["pan"]),
    "projection.px": lambda i, _: project(i, [i["x"], i["y"], i["z"]])[i["axis"]], "projection.depth": lambda i, _: project(i, [i["x"], i["y"], i["z"]])["depth"],
    "projection.side": lambda i, _: "front" if project(i, [i["x"], i["y"], i["z"]]) else "behind",
    "coverage.pixels": lambda i, _: pixels(i), "fill.crack-pixels": lambda i, _: cracks(i), "depth.winner": lambda i, _: nearest(i),
    "coverage.stratified-exact": lambda i, _: stratified(i), "coverage.stratified-bound": lambda i, _: edge_share(i), "coverage.stratified-mean": lambda i, _: edge_share(i),
    "furnace.unlit-max-error": define(0, "surface", "unlit"), "furnace.ambient-ratio": define(1, "albedo", "ambient"), "radiance.ratio": lambda i, _: lambert(i),
    "energy.inverse-square": lambda i, _: (exact(i["h2"]) / exact(i["h1"])) ** 2, "energy.lambert-albedo": lambda i, _: i["albedo"],
    "sim.order": lambda i, _: order(i), "sim.energy-ratio": lambda i, _: energy(i),
    "collision.outcome": lambda i, _: "refused" if walk(i) is None else "accepted", "collision.ground-height": lambda i, _: ground(i),
    "colour.decode-max-error": define(0, "codes"), "colour.wrong-codes": define(0, "thresholds", "offset"),
    "colour.display-code": lambda i, _: encode(i["linear"] if "linear" in i else float(edge_share(i)) * i["surface"] + (1 - float(edge_share(i))) * i["behind"]),
    "colour.chromaticity": lambda i, _: cie(i)[i["axis"]], "colour.luminance": lambda i, _: cie(i)["Y"],
}


def same(a, b, slack):
    if isinstance(a, str) or isinstance(b, str): return a == b
    return abs(float(a) - float(b)) <= slack
def check(receipt):
    """Problems, and how many expected values were worked out and how many are definitions."""
    problems, worked, defined = [], 0, 0
    if not receipt["measurements"]: problems.append("the receipt has no measurements")
    for m in receipt["measurements"]:
        say = lambda text: problems.append(f"{m['id']}: {text}")
        if m["quantity"] not in RULES: say(f"no rule for {m['quantity']}"); continue
        try: want = RULES[m["quantity"]](Inputs(m["inputs"]), m.get("sampleRate")); worked += 1
        except Definition as d: want = d.value; defined += 1
        except Exception as e: say(f"{e}" if isinstance(e, LookupError) else f"{type(e).__name__}: {e}"); continue
        if not same(m["expected"], want, 0 if isinstance(want, int) else 1e-9 * max(1, abs(float(want)) if not isinstance(want, str) else 1)): say(f"expects {m['expected']}, but its inputs give {float(want) if isinstance(want, F) else want}")
        ok = same(m["actual"], want, m["tolerance"] * (1 + 1e-9) + 1e-15)
        if ok != (m["verdict"] == "pass"): say(f"is marked {m['verdict']}, but {m['actual']} against {want} is a {'pass' if ok else 'fail'}")
    return problems, worked, defined


if __name__ == "__main__":
    failed = len(sys.argv) < 2
    for path in sys.argv[1:]:
        receipt = json.load(open(path)); problems, worked, defined = check(receipt)
        print(f"{receipt['domain']}: {len(receipt['measurements'])} cases, {worked} worked out from their inputs, {defined} true by definition, {len(problems)} wrong")
        for p in problems[:40]: print("  " + p)
        failed |= bool(problems)
    sys.exit(failed)
