import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { applyOps, type Scene } from "@shared/scene";
import "@shared/lens/experience/registration";
import type { Take } from "@shared/takes";
import { barrier, sightlineBounds, sightlineFixture, widenAperture } from "../../../../tests/fixtures/experience/sightline-review";
import { SightlineReviewPanel } from "./sightline-review";

const empty: Scene = {
  id: "scene", projectId: "project", title: "Sightlines", discipline: "stage", bounds: sightlineBounds,
  revision: 0, settings: {}, objects: [],
};
const first = applyOps(empty, sightlineFixture()), second = applyOps(first, [widenAperture]);
const take = (id: string, snapshot: Scene) => ({ id, number: 1, name: id, snapshot }) as Take;
function open(a: Scene, b: Scene) {
  render(<SightlineReviewPanel a={take("A", a)} b={take("B", b)} />);
  const panel = screen.getByTestId("sightline-review") as HTMLDetailsElement;
  panel.open = true;
  fireEvent(panel, new Event("toggle"));
  return panel;
}
afterEach(cleanup);

it("names the three targets the wider opening reveals", () => {
  open(first, second);
  expect(screen.getByRole("status").textContent).toContain("15/15 targets visible in A, 15/15 in B");
  expect(screen.getByRole("status").textContent).toContain("meant to conceal");
  fireEvent.click(screen.getByRole("button", { name: "Second visit" }));
  expect(screen.getByRole("status").textContent).toBe("Second visit: 12/15 targets visible in A, 15/15 in B.");
  const changes = within(screen.getByRole("list", { name: "Changed targets" })).getAllByRole("listitem");
  expect(changes).toHaveLength(3);
  changes.forEach(row => expect(row.textContent).toMatch(/x 1\.60 m.*Blocked → Visible/));
  expect(screen.getAllByText(/Visible, changed/)).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Show A" }));
  expect(screen.getAllByText(/Blocked, changed/)).toHaveLength(3);
  expect(screen.getByText("Display volume 0.30 m³ → 0.27 m³")).toBeTruthy();
});

it("names the first obstruction and recalculates after an eye moves", () => {
  open(first, applyOps(second, [barrier]));
  expect(screen.getByRole("status").textContent).toContain("0/15 in B");
  expect(within(screen.getByRole("list", { name: "First obstructions in B" })).getAllByText(/Blocked at Temporary barrier/)).toHaveLength(15);
  const z = screen.getByLabelText("Eye z");
  fireEvent.change(z, { target: { value: "-0.5" } });
  fireEvent.blur(z);
  expect(screen.getByRole("status").textContent).not.toContain("0/15 in B");
});

it("says what is missing when no display opening is shared", () => {
  open(empty, second);
  expect(screen.getByRole("status").textContent).toContain("same wall or box with a window opening");
});
