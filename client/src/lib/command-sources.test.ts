import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { findNamed, NAMED_LIMIT, registerCommandSource, startsWords, useCommandSources } from "./command-sources";

const item = (name: string) => ({ id: name, name, run: () => {} });

describe("names in Commands", () => {
  it("lists nothing until a name is typed, and never more than a few of a large scene", () => {
    const many = Array.from({ length: 5000 }, (_, i) => item(`Flat ${i + 1}`));
    expect(findNamed(many, "  ")).toEqual({ shown: [], more: 0 });
    const found = findNamed(many, "flat");
    expect(found.shown).toHaveLength(NAMED_LIMIT);
    expect(found.more).toBe(5000 - NAMED_LIMIT);
    expect(findNamed(many, "flat 4321")).toEqual({ shown: [many[4320]], more: 0 });
  });

  it("puts names that start with the text first, whatever the case", () => {
    expect(findNamed([item("Quiet projection"), item("Projection"), item("Exit")], "PROJ").shown.map((i) => i.name)).toEqual(["Projection", "Quiet projection"]);
  });

  it("never leaves the name itself among the uncounted rest", () => {
    const many = [...Array.from({ length: 20 }, (_, i) => item(`Flat ${i + 10}`)), item("Flat 1")];
    expect(findNamed(many, " flat 1 ").shown[0].name).toBe("Flat 1");
  });

  it("matches a command when every typed word starts one of its words", () => {
    for (const text of ["export", "EXP", "handoff", "exp pack", "pack exp", " export ", "Export handoff package"]) expect(startsWords("Export handoff package", text), text).toBe(true);
    for (const text of ["port", "export scene", "xhp", "", "(", "exporter"]) expect(startsWords("Export handoff package", text), text).toBe(false);
    expect(startsWords("Open Jobs (render queue)", "render")).toBe(true);
    expect(startsWords("Lumière: régler", "ré")).toBe(true);
  });

  it("puts what the open page holds before fetched names, whichever registered first", () => {
    const offs = [
      registerCommandSource({ id: "far", heading: "Scenes", items: () => [], load: async () => {} }),
      registerCommandSource({ id: "here", heading: "Objects", items: () => [] }),
    ];
    expect(renderHook(() => useCommandSources()).result.current.map((s) => s.id)).toEqual(["here", "far"]);
    offs.forEach((off) => off());
  });

  it("refuses two sources with one id", () => {
    const off = registerCommandSource({ id: "test", heading: "Test", items: () => [] });
    expect(() => registerCommandSource({ id: "test", heading: "Test", items: () => [] })).toThrow("Duplicate command source: test");
    off();
    registerCommandSource({ id: "test", heading: "Test", items: () => [] })();
  });
});
