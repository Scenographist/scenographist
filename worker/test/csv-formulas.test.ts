// No text from a scene may run as a formula when a spreadsheet opens an exported CSV.
import { expect, it } from "vitest";
import "../../shared/registrations";
import { csvGuard } from "../../shared/csv-guard";
import { openingScheduleCsv } from "../../shared/lens/arch/openings";
import { scheduleCsv, scheduleRows } from "../../shared/lens/arch/schedule";
import { csv, id } from "../../shared/lens/experience/packs";
import { cutListCsv } from "../services/buildsheet/csv";
import { parseCsv } from "../services/export/csv";
import { obj } from "./lens-helpers";
import type { Scene } from "../../shared/scene";

const formula = '=HYPERLINK("https://example.test","open")';
const running = (text: string) => parseCsv(text).flat().filter((v) => /^\s*[=+@-]/.test(v) && !/^-?\d/.test(v));

it("guards the furniture schedule and the cut list, which come from names, materials and notes", () => {
  const schedule = scheduleCsv(scheduleRows([obj("chair", { name: formula, group: "props", material: formula, notes: `\t${formula}` })]));
  expect(running(schedule)).toEqual([]);
  expect(parseCsv(schedule.replace(/\n(?=[^\n]*$)/, "\r\n"))[1].filter((v) => v.includes("HYPERLINK"))).toEqual([`'${formula}`, `'${formula}`, `'\t${formula}`]);
  const part = { partNo: formula, name: formula, quantity: 1, lengthM: 1, widthM: 0.5, thicknessM: 0.018, material: formula, notes: formula } as unknown as Parameters<typeof cutListCsv>[0]["parts"][number];
  const cuts = cutListCsv({ sceneTitle: formula, pieceName: formula, fidelity: "exact", parts: [part], dimensions: [{ key: "k", label: formula, valueM: 1, checked: false }] });
  expect(running(cuts)).toEqual([]);
  expect(cuts.match(/HYPERLINK/g)).toHaveLength(7);
});

it("guards an ID that starts a formula, and writes every other ID exactly", () => {
  const wall = obj(formula, { kind: "wall", name: "Wall" }), door = obj("@door", { kind: "opening", name: "Door", parentId: formula, params: { type: "door" } });
  const openings = openingScheduleCsv({ id: "s", revision: 1, objects: [wall, door], settings: {} } as unknown as Scene, { revision: 1, take: null });
  expect(openings).toContain("HYPERLINK");
  expect(running(openings)).toEqual([]);
  for (const plain of [" graphic ", "Écran A", "a=b", "x-1", "obj-7f"]) expect(csv(["ID"], [[id(plain)]])).toBe(`"ID"\r\n"${plain}"\r\n`);
  expect(csv(["Y"], [[-1.5]])).toBe('"Y"\r\n-1.5\r\n');
  expect(["=1", " +1", "@a", "-a", "a", ""].map(csvGuard)).toEqual(["'=1", "' +1", "'@a", "'-a", "a", ""]);
});
