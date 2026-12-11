import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReceivingChooser, ReceivingHelp } from "./receiving-help";
import { RECEIVING_CHOOSER } from "@/lib/receiving-help";

const fetch = vi.fn();
beforeEach(() => {
  fetch.mockReset();
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Keyboard walk: every control is a real button with a name, reached by focus and activated, nothing on hover. */
function controls(container: HTMLElement) {
  const all = Array.from(
    container.querySelectorAll<HTMLElement>("button, a, [tabindex]"),
  );
  for (const el of all) {
    expect(el.tagName, "only native buttons").toBe("BUTTON");
    expect(el.getAttribute("tabindex"), "no tabindex override").toBeNull();
    expect(el.textContent?.trim(), "visible name").toBeTruthy();
    expect(
      el.getAttribute("title"),
      "nothing hidden in a hover title",
    ).toBeNull();
  }
  return all;
}

it("STEP help opens from its button by keyboard, expands the name, and labels FreeCAD as pending", () => {
  const { container } = render(<ReceivingHelp format="step" />);
  const [toggle] = controls(container);
  expect(toggle.textContent).toContain("How to check the STEP file");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  toggle.focus();
  expect(document.activeElement).toBe(toggle);
  fireEvent.click(toggle); // Enter and Space activate a native button as a click
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const panel = screen.getByRole("region", { name: "STEP help" });
  expect(toggle.getAttribute("aria-controls")).toBe(panel.id);
  expect(within(panel).getByRole("heading", { level: 3 }).textContent).toMatch(
    /^STEP \(ISO 10303/,
  );
  expect(panel.textContent).toContain("It should read 2400 mm");
  expect(
    within(panel).getByTestId("receiving-help-evidence-summary").textContent,
  ).toContain(
    "No receiving application has been confirmed for this file yet. Pending: FreeCAD 1.1.3.",
  );
  expect(panel.textContent).toContain(
    "Pending: FreeCAD 1.1.3. Run and recorded in an open change (#347), not yet reviewed",
  );
  expect(panel.textContent).toContain("File check only (OpenCascade");
  expect(panel.textContent).toContain("This is not an import test.");
  expect(panel.textContent).not.toMatch(/Tested in FreeCAD/);
  controls(container);
  fireEvent.click(toggle);
  expect(screen.queryByRole("region", { name: "STEP help" })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("IFC help keeps Bonsai pending and shows the rotated Flat example", () => {
  render(<ReceivingHelp format="ifc" />);
  fireEvent.click(
    screen.getByRole("button", { name: "How to check the IFC file" }),
  );
  const panel = screen.getByRole("region", { name: "IFC help" });
  expect(panel.textContent).toContain("IFC (Industry Foundation Classes");
  expect(panel.textContent).toContain("(−3, 1.5, 1.9) m");
  expect(panel.textContent).toContain("Pending: Bonsai.");
  expect(panel.textContent).not.toMatch(/Tested in Bonsai/);
  expect(fetch).not.toHaveBeenCalled();
});

it("a format with a real receiver record says Tested, with tool, version and date", () => {
  render(<ReceivingHelp format="glb" />);
  fireEvent.click(
    screen.getByRole("button", { name: "How to check the GLB file" }),
  );
  expect(
    screen.getByTestId("receiving-help-evidence-summary").textContent,
  ).toContain("Tested in Blender 4.0.2 and 5.3.1 (2026-12-09).");
});

it("the chooser answers each need in a live region, by keyboard, without a request", () => {
  const { container } = render(<ReceivingChooser />);
  const buttons = controls(container);
  expect(buttons).toHaveLength(RECEIVING_CHOOSER.length);
  const status = screen.getByRole("status");
  expect(status.textContent).toContain("Choose the need closest to yours.");
  buttons.forEach((b, i) => {
    b.focus();
    fireEvent.click(b);
    expect(b.getAttribute("aria-pressed")).toBe("true");
    expect(status.textContent).toContain(RECEIVING_CHOOSER[i].answer);
  });
  expect(fetch).not.toHaveBeenCalled();
});
