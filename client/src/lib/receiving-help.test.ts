import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PACKS } from "@/components/export/types";
import {
  RECEIVING_CHOOSER,
  RECEIVING_HELP,
  evidenceSummary,
  searchReceivingHelp,
  type ReceivingHelpEntry,
} from "./receiving-help";

// The help is checked against the sources the product uses, read as text so
// this client test does not import Worker code.
const root = resolve(import.meta.dirname, "../../..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const targets = read("worker/services/export/targets.ts");
const contributors = read("worker/services/export/contributors.ts");
const dialog = read("client/src/components/export/ExportDialog.tsx");
const buildSheet = read("client/src/components/build-sheet/BuildSheet.tsx");
const statuses = read("client/src/components/export/types.ts");
const sheet = read("worker/services/buildsheet/sheet.ts");
const entry = (format: string) =>
  RECEIVING_HELP.find((e) => e.format === format)!;

/** Every string in an entry or chooser answer, for whole-content checks. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}
const allText = strings([RECEIVING_HELP, RECEIVING_CHOOSER]);

describe("format inventory against the handoff UI", () => {
  it("has one entry for each exchange-geometry format the Export dialog names, with its declared units", () => {
    const line = /Exchange geometry keeps its declared units: ([^;]+);/.exec(
      dialog,
    )?.[1];
    expect(line, "units line in ExportDialog.tsx").toBeTruthy();
    const declared: Record<string, string> = {};
    for (const part of line!.split(", ")) {
      const [formats, unit] = part.split(" ");
      for (const f of formats.split("/")) declared[f.toLowerCase()] = unit;
    }
    expect(Object.keys(declared).sort()).toEqual(
      RECEIVING_HELP.map((e) => e.format).sort(),
    );
    const word = {
      mm: "millimetres",
      cm: "centimetres",
      metres: "metres",
    } as Record<string, string>;
    for (const e of RECEIVING_HELP)
      expect(e.units.startsWith(word[declared[e.format]]), e.format).toBe(true);
  });

  it("names only actions and targets the product offers", () => {
    const packTitles = PACKS.map((p) => p.title);
    for (const e of RECEIVING_HELP) {
      if (e.action.where === "build-sheet") {
        expect(buildSheet).toContain(`step: "${e.action.button}"`);
        expect(buildSheet).toContain(`>${e.action.unavailableButton}<`);
        continue;
      }
      expect(packTitles).toContain(e.action.pack);
      const pack = PACKS.find((p) => p.title === e.action.pack)!.kind;
      const row = targets
        .split("\n")
        .find((l) => l.includes(`label: "${e.action.target}"`));
      expect(row, `${e.format}: target "${e.action.target}"`).toBeTruthy();
      expect(row).toContain(`pack: "${pack}"`);
      expect(row).toContain(`status: "Built in"`);
      expect(contributors, `${e.format}: ${e.action.path}`).toMatch(
        new RegExp(`path: ?["']${e.action.path.replace(".", "\\.")}["']`),
      );
    }
  });

  it("separates the build sheet's piece file from scene files, and says the piece has no scene position", () => {
    expect(
      RECEIVING_HELP.filter((e) => e.placement === "piece").map(
        (e) => e.format,
      ),
    ).toEqual(["step"]);
    expect(sheet).toContain("Z up");
    expect(entry("step").check.join(" ")).toMatch(
      /position and rotation in the scene are not in the file/,
    );
  });

  it("quotes the real blocked-STEP state and its way out", () => {
    const reason = /STEP_UNAVAILABLE_REASON =\s*"([^"]+)"/.exec(sheet)?.[1];
    expect(reason).toContain("visual only");
    expect(reason).toContain("Rebuild it as exact geometry");
    const recovery = entry("step").recovery.find((r) =>
      r.problem.includes("STEP unavailable"),
    )!;
    expect(recovery.nextStep).toContain("visual only");
    expect(recovery.nextStep).toContain("Rebuild it as exact geometry");
  });

  it("states no cost the product does not: both export paths spend no credits", () => {
    expect(dialog).toContain("no credits are spent");
    expect(sheet).toContain("no provider, no credits");
    for (const e of RECEIVING_HELP)
      expect(e.cost).toMatch(/^No credits are spent/);
  });
});

describe("plain language", () => {
  it("expands every format name on first use", () => {
    for (const e of RECEIVING_HELP)
      expect(e.expanded.startsWith(`${e.name} (`), e.format).toBe(true);
    expect(entry("step").expanded).toContain("ISO 10303");
    expect(entry("ifc").expanded).toContain("Industry Foundation Classes");
  });
});

describe("examples against the current fixtures", () => {
  it("the STEP platform example is the template-case platform", () => {
    const cases = JSON.parse(
      read("scripts/export-validation/template-cases.json"),
    ) as {
      name: string;
      size: { width: number; depth: number; height: number };
      params: { deckThickness: number };
      expected: { solids: number };
    }[];
    const p = cases.find((c) => c.name === "platform")!;
    const mm = (m: number) => Math.round(m * 1000);
    const [w, d, h, t] = [
      mm(p.size.width),
      mm(p.size.depth),
      mm(p.size.height),
      mm(p.params.deckThickness),
    ];
    const text = entry("step").example;
    expect(text).toContain(
      `${p.size.width} m wide, ${p.size.depth} m deep and ${p.size.height} m high with a ${p.params.deckThickness} m deck`,
    );
    expect(text).toContain(
      `Deck, ${w} × ${d} × ${t} mm on top (Z ${h - t} to ${h} mm)`,
    );
    expect(text).toContain(`Frame, ${w} × ${d} × ${h - t} mm below`);
    expect(entry("step").check.join(" ")).toContain(`It should read ${w} mm`);
    expect(entry("step").check.join(" ")).toContain(
      `(${p.expected.solids} for the test platform)`,
    );
  });

  it("the IFC rotated example is the contract fixture's Flat, derived here from the scene rules", () => {
    const fixtures = read("scripts/export-validation/fixtures.ts");
    const base = read("scripts/export-fixtures.ts");
    const rot =
      /flat\.rotation = \{ x: (-?[\d.]+), y: (-?[\d.]+), z: (-?[\d.]+) \}/
        .exec(fixtures)!
        .slice(1)
        .map(Number);
    const pos =
      /object\("flat", \{[^}]*\}, position: \{ x: (-?[\d.]+), y: (-?[\d.]+), z: (-?[\d.]+) \}/
        .exec(base)!
        .slice(1)
        .map(Number);
    const deck =
      /object\("deck", \{ name: "Deck", size: \{ width: ([\d.]+), depth: [\d.]+, height: [\d.]+ \}, position: \{ x: ([\d.-]+), y: ([\d.-]+), z: ([\d.-]+) \}/
        .exec(base)!
        .slice(1)
        .map(Number);
    // Scene rotation is degrees about X, then Y, then Z: R = Rz·Ry·Rx. Y-up to Z-up is (x, -z, y).
    const [ax, ay, az] = rot.map((v) => (v * Math.PI) / 180);
    const up = [
      -Math.sin(az) * Math.cos(ax) + Math.cos(az) * Math.sin(ay) * Math.sin(ax),
      Math.cos(az) * Math.cos(ax) + Math.sin(az) * Math.sin(ay) * Math.sin(ax),
      Math.cos(ay) * Math.sin(ax),
    ];
    const zUp = (v: number[]) => [v[0], -v[2], v[1]];
    const fmt = (v: number[], dp: number) =>
      `(${v
        .map((x) =>
          (Math.abs(x) < 1e-9 ? 0 : x)
            .toFixed(dp)
            .replace(/\.?0+$/, "")
            .replace("-", "−"),
        )
        .join(", ")})`;
    const text = entry("ifc").example;
    expect(text).toContain(
      `rotated ${rot[0]}° about X, ${String(rot[1]).replace("-", "−")}° about Y and ${rot[2]}° about Z`,
    );
    expect(text).toContain(`centre is at ${fmt(zUp(pos), 2)} m`);
    expect(text).toContain(`leans to ${fmt(zUp(up), 2)}`);
    expect(entry("ifc").check.join(" ")).toContain(
      `Deck: centre ${fmt(zUp(deck.slice(1)), 2)} m`,
    );
    expect(entry("dxf").example).toContain(`${deck[0]} m wide`);
  });
});

describe("evidence is never stronger than the records", () => {
  it("cites only record files that exist, and a receiver record names its tool, version and date", () => {
    for (const e of RECEIVING_HELP)
      for (const ev of e.evidence) {
        if (ev.kind === "pending") continue;
        expect(existsSync(resolve(root, ev.record)), ev.record).toBe(true);
        const text = read(ev.record);
        expect(ev.record).toContain(ev.date);
        if (ev.kind === "receiver") {
          expect(text, `${ev.record} names ${ev.tool}`).toContain(ev.tool);
          for (const v of ev.version.match(/\d+\.\d+\.\d+/g) ?? [])
            expect(text, `${ev.record} names ${v}`).toContain(v);
          expect(text).not.toMatch(/"evidence": "(file validity|parser)/);
        } else {
          expect(text).toMatch(
            /not a receiver pass|NOT receiver|parser\/kernel|file validity/i,
          );
        }
      }
  });

  it("cites the merged FreeCAD run and keeps its part-name result", () => {
    const freecad = entry("step").evidence.find(
      (e) => "tool" in e && e.tool === "FreeCAD",
    )!;
    expect(freecad.kind).toBe("receiver");
    if (freecad.kind !== "receiver") return;
    const record = JSON.parse(read(freecad.record)) as {
      evidence: string;
      receiver: { application: string; version: string };
      pieces: { receiver: string; namesKept: boolean }[];
    };
    expect(record.evidence).toMatch(/^receiver run: FreeCAD/);
    expect(record.receiver).toMatchObject({
      application: "FreeCAD",
      version: freecad.version,
    });
    expect(record.pieces.length).toBeGreaterThan(0);
    expect(record.pieces.every((p) => p.receiver === "ok")).toBe(true);
    // No piece kept its authored names, so the help must say so.
    expect(record.pieces.some((p) => p.namesKept)).toBe(false);
    expect(freecad.didNot).toMatch(/^Part names/);
    expect(freecad.cameAcross).toMatch(/without the interface/);
    expect(evidenceSummary(entry("step"))).toBe(
      "Tested in FreeCAD 1.1.3 (2026-12-10). The file itself has been checked by a parser, which is not an import test.",
    );
  });

  it("keeps Bonsai pending and says what result would count as a successful import", () => {
    const bonsai = entry("ifc").evidence.find(
      (e) => "tool" in e && e.tool === "Bonsai",
    )!;
    expect(bonsai.kind).toBe("pending");
    if (bonsai.kind === "pending")
      expect(bonsai.nextStep).toMatch(
        /named Bonsai version.*this exact file.*GlobalId.*1 mm.*metres.*dated record/,
      );
    expect(entry("ifc").limits.join(" ")).toMatch(
      /does not show how a BIM application imports it/,
    );
  });

  it("says no receiving application is confirmed when there is no evidence at all", () => {
    const none: Pick<ReceivingHelpEntry, "evidence"> = { evidence: [] };
    expect(evidenceSummary(none)).toBe(
      "No receiving application has been confirmed for this file yet.",
    );
    const fileOnly = {
      evidence: entry("ifc").evidence.filter((e) => e.kind === "fileCheck"),
    };
    expect(evidenceSummary(fileOnly)).not.toContain("Tested");
    expect(evidenceSummary(fileOnly)).toContain("not an import test");
  });

  it("promises no round trip: every entry says nothing has been tested coming back", () => {
    for (const e of RECEIVING_HELP)
      expect(
        e.limits.some((l) =>
          l.startsWith("Nothing has been tested coming back"),
        ),
        e.format,
      ).toBe(true);
    const claims = allText.filter((s) =>
      /lossless|round[- ]trip|fully compatible|guarantee|re-?imports? (correctly|cleanly)/i.test(
        s,
      ),
    );
    expect(claims).toEqual([]);
  });
});

describe("decision help", () => {
  it("answers each need with formats that have entries, including editable geometry, coordination and preview", () => {
    const needs = RECEIVING_CHOOSER.map((a) => a.need).join(" | ");
    for (const n of [
      /edit in CAD/,
      /architect's or venue's model/,
      /visual preview/,
      /no position/,
      /not in the file/,
      /No export suits/,
      /missing from the package/,
    ])
      expect(needs).toMatch(n);
    for (const a of RECEIVING_CHOOSER)
      for (const f of a.formats)
        expect(RECEIVING_HELP.some((e) => e.format === f)).toBe(true);
  });

  it("separates a missing file from an unsupported format, using the target statuses the dialog shows", () => {
    const a = RECEIVING_CHOOSER.find((x) =>
      x.need.includes("missing from the package"),
    )!;
    for (const status of ["Built in", "Soon", "Desktop only"]) {
      expect(a.answer).toContain(status);
      expect(statuses).toContain(`"${status}"`);
    }
    expect(targets).toMatch(/label: "DWG", status: "Desktop only"/);
  });

  it("finds entries by alias, scoped to receiving tools", () => {
    expect(searchReceivingHelp("freecad").entries.map((e) => e.format)).toEqual(
      ["step"],
    );
    expect(searchReceivingHelp("stp").entries.map((e) => e.format)).toEqual([
      "step",
    ]);
    expect(searchReceivingHelp("Bonsai").entries.map((e) => e.format)).toEqual([
      "ifc",
    ]);
    expect(searchReceivingHelp("dwg").entries.map((e) => e.format)).toEqual([
      "dxf",
    ]);
    expect(searchReceivingHelp("preview").answers.map((a) => a.need)).toEqual([
      "I need a visual preview",
    ]);
    expect(searchReceivingHelp("credits")).toEqual({
      entries: [],
      answers: [],
    });
    expect(searchReceivingHelp("  ")).toEqual({ entries: [], answers: [] });
    const aliases = RECEIVING_HELP.flatMap((e) => e.aliases);
    expect(new Set(aliases).size).toBe(aliases.length);
  });
});

describe("safe to publish", () => {
  it("contains no network action and no local machine path", () => {
    expect(
      allText.filter((s) => /https?:|:\/\/|\bcurl\b|\bfetch\(/i.test(s)),
    ).toEqual([]);
    expect(
      allText.filter((s) => /\/home\/|\/tmp\/|\/Users\/|[A-Z]:\\|~\//.test(s)),
    ).toEqual([]);
  });
});
