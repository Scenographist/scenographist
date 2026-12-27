import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { OutputChoice, outputGate, type ComposerOutput } from "./composer-output";

afterEach(cleanup);
const declared = (over: object, contract = "scenographist.capabilities/v1") => ({
  contract, capabilities: [{ id: "generation.image", state: "available", message: "Image generation is available.", ...over }],
});

it("sends only an available image with an approved price", () => {
  expect(outputGate("image", declared({ credits: 2 }), false)).toEqual({ ok: true, credits: 2 });
  expect(outputGate("image", declared({ credits: 0 }), false)).toEqual({ ok: true, credits: 0 });
});

it("fails closed for anything unknown", () => {
  for (const [inventory, failed] of [
    [undefined, false], [declared({ credits: 2 }), true], [declared({}), false], [declared({ credits: -1 }), false], [declared({ credits: 1.5 }), false],
    [declared({ credits: 2, state: "unavailable" }), false], [declared({ credits: 2 }, "other/v9"), false], [{ contract: "scenographist.capabilities/v1", capabilities: [] }, false],
  ] as const) expect(outputGate("image", inventory as never, failed).ok, JSON.stringify(inventory)).toBe(false);
  for (const output of ["video", "3d", "cad"] as const) expect(outputGate(output, declared({ credits: 2 }), false).ok).toBe(false);
});

it("says why the server withdrew it", () => {
  expect(outputGate("image", declared({ state: "unavailable", message: "Switched off here." }), false)).toEqual({ ok: false, reason: "Switched off here." });
});

it("does not call a missing row a missing price (#1143)", () => {
  expect(outputGate("image", { contract: "scenographist.capabilities/v1", capabilities: [] }, false)).toEqual({ ok: false, reason: "Image generation from a message is not offered yet." });
});

it("is one exclusive choice that arrows move", () => {
  function Harness() { const [value, set] = useState<ComposerOutput>("image"); return <OutputChoice value={value} onChange={set} testPrefix="t" />; }
  render(<Harness />);
  const checked = () => screen.getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.getAttribute("aria-label"));
  fireEvent.click(screen.getByRole("radio", { name: "CAD" }));
  expect(checked()).toEqual(["CAD"]);
  screen.getByRole("radio", { name: "CAD" }).focus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(checked()).toEqual(["Image"]);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Image");
});
