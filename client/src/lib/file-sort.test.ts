import { expect, it } from "vitest";
import { sortFiles } from "./file-sort";

const file = (name: string, size: number, createdAt: string) => ({ name, size, createdAt });
const files = [
  file("Plan 10.dxf", 300, "2026-12-01T00:00:00.000Z"),
  file("plan 2.dxf", 300, "2026-12-03T00:00:00.000Z"),
  file("Archive.pdf", 900, "not a date"),
];
const names = (sort: Parameters<typeof sortFiles>[1]) => sortFiles(files, sort).map((f) => f.name);

it("orders by newest, by name as a person reads it and by largest, with ties by name", () => {
  expect(names("modified")).toEqual(["plan 2.dxf", "Plan 10.dxf", "Archive.pdf"]);
  expect(names("name")).toEqual(["Archive.pdf", "plan 2.dxf", "Plan 10.dxf"]);
  expect(names("size")).toEqual(["Archive.pdf", "plan 2.dxf", "Plan 10.dxf"]);
  expect(files.map((f) => f.name)).toEqual(["Plan 10.dxf", "plan 2.dxf", "Archive.pdf"]); // the source is untouched
  expect(sortFiles([file("b", Number.NaN, ""), file("a", 1, "")], "size").map((f) => f.name)).toEqual(["a", "b"]);
});
