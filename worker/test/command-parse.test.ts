import { describe, expect, it } from "vitest";
import { parseCases, sampleSpecs } from "../../shared/commands/parse-cases";
import { formatCommand, parseCommand, refKinds, resolutions, type ArgSpec, type Value } from "../../shared/commands/parse";

/** A small seeded generator, so a failure can be repeated. */
function random(seed: number) {
  const next = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
  const int = (n: number) => Math.floor(next() * n), pick = <T,>(list: readonly T[]) => list[int(list.length)];
  return { int, pick };
}
type Random = ReturnType<typeof random>;
const pieces = ["a", "Bench", " ", "  ", '"', "\\", "“", "”", "'", "--ar", "--", "—", "@", "#", "take:", "/", "//", "é", "م", "🙂", "\n", "\t", "=", "1.2", "m", "6\"", ",", "0", "x", "16:9", "\u0000", "__proto__"];
const words = (r: Random, most: number) => Array.from({ length: 1 + r.int(most) }, () => r.pick(pieces)).join("");

function sample(arg: ArgSpec, r: Random): Value {
  switch (arg.type) {
    case "text": return words(r, 8);
    case "choice": return r.pick(arg.choices);
    case "ref": return { kind: r.pick(arg.kinds), name: words(r, 5) };
    case "length": return (r.int(4_000_000_000) - 2_000_000_000) / 10 ** r.int(9) || 0;
    case "duration": return (1 + r.int(1_000_000)) / 1000;
    case "size": return { width: 1 + r.int(9999), height: 1 + r.int(9999) };
    case "ratio": return { across: 1 + r.int(99), down: (1 + r.int(999)) / 100 };
    case "resolution": return r.pick(resolutions);
    case "fps": return (1 + r.int(240_000)) / 1000;
    case "seed": return r.int(4_294_967_296);
    case "count": return 1 + r.int(1000);
    case "switch": return true;
  }
}

describe("typed commands (#1391)", () => {
  it.each(parseCases)("%s", (text, reading, locale) => {
    expect(parseCommand(text, sampleSpecs, locale)).toEqual(reading);
  });

  it("reads back what it writes, in every language", () => {
    const everything = [{ name: "all", args: [{ name: "o", type: "ref", kinds: refKinds }, { name: "l", type: "length" }, { name: "t", type: "text", rest: true }] as ArgSpec[], flags: sampleSpecs.flatMap((s) => s.flags ?? []) }, ...sampleSpecs];
    for (let seed = 1; seed <= 3000; seed++) {
      const r = random(seed), spec = r.pick(everything), values: Record<string, Value> = {};
      let open = true;
      for (const arg of spec.args) if (open && (arg.required || r.int(4))) values[arg.name] = sample(arg, r); else open = false;
      for (const flag of spec.flags ?? []) if (flag.required || r.int(2)) values[flag.name] = sample(flag, r);
      const locale = r.pick(["en", "fr", "tr", "ar"] as const), text = formatCommand({ command: spec.name, values }, everything, locale);
      expect(parseCommand(text, everything, locale), `seed ${seed}: ${text}`).toEqual({ kind: "ok", command: spec.name, values });
    }
  });

  it("never throws, and never turns text that starts with a slash into a prompt", () => {
    for (let seed = 1; seed <= 20_000; seed++) {
      const r = random(seed), name = r.pick(["", "paint ", "film ", "shift ", "version ", "version save ", "attach ", "piant "]);
      const text = `/${name}${words(r, 12)}`, reading = parseCommand(text, sampleSpecs, r.pick(["en", "fr", "tr", "ar"] as const));
      if (reading.kind === "text") expect(text.startsWith("//"), text).toBe(true);
    }
  });

  it("stays quick on the longest text it accepts", () => {
    for (const piece of ["1", " 1", '"', '\\"', "@", "a ", "1m", "--ar=", "—", "/"]) {
      const started = performance.now();
      parseCommand(`/paint ${piece.repeat(9_000 / piece.length)}`, sampleSpecs);
      parseCommand(`/${piece.repeat(9_000 / piece.length)}`, sampleSpecs);
      parseCommand(`/film #a --for ${piece.repeat(9_000 / piece.length)}`, sampleSpecs);
      expect(performance.now() - started, piece).toBeLessThan(1000);
    }
  });
});
