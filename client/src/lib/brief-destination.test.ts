import { expect, it } from "vitest";
import { briefDestination, destinationKnown, destinationReason } from "./brief-destination";

const list = [{ id: "p1", title: "Orbital Opera" }, { id: "p2", title: "Mirror pavilion" }];

it("assumes no project while loading or after a failure, including during a retry", () => {
  expect(briefDestination({ fetching: true }, "", null, "Hall")).toEqual({ state: "loading" });
  expect(briefDestination({ fetching: false, error: new Error("Synthetic outage") }, "p1", null, "Hall")).toEqual({ state: "failed", message: "Synthetic outage" });
  expect(briefDestination({ fetching: true, error: new Error("Synthetic outage") }, "", null, "Hall")).toEqual({ state: "loading" });
  for (const d of [briefDestination({ fetching: true }, "", null, "Hall"), briefDestination({ fetching: false, error: new Error("x") }, "", null, "Hall")]) {
    expect(destinationKnown(d)).toBe(false);
    expect(destinationReason(d)).toBeTruthy();
  }
});

it("defaults to the most recent project and keeps an explicit pick, or asks again when it is gone", () => {
  expect(briefDestination({ data: list, fetching: false }, "", null, "")).toMatchObject({ state: "chosen", projectId: "p1", explicit: false });
  expect(briefDestination({ data: list, fetching: true }, "p2", null, "")).toMatchObject({ state: "chosen", projectId: "p2", explicit: true });
  const gone = briefDestination({ data: list, fetching: false }, "p9", null, "");
  expect(gone).toEqual({ state: "reselect" });
  expect(destinationKnown(gone)).toBe(false);
  expect(destinationReason(gone)).toContain("Choose again");
});

it("offers a new project for a confirmed empty list, or once one was named", () => {
  const d = briefDestination({ data: [], fetching: false }, "", null, "  Harbour light exhibition, three rooms, one way, opening B at 2.20 m  ");
  expect(d).toEqual({ state: "new", name: "Harbour light exhibition, three rooms, one way, op" });
  expect(destinationKnown(d)).toBe(true);
  expect(briefDestination({ data: [], fetching: false }, "", "Harbour light", "anything")).toEqual({ state: "new", name: "Harbour light" });
  // Also when the project the brief belonged to was the last one.
  expect(briefDestination({ data: [], fetching: false }, "p9", "Harbour light", "anything")).toEqual({ state: "new", name: "Harbour light" });
  // Named in New scene, where there are others to choose.
  expect(briefDestination({ data: list, fetching: false }, "", "Gala", "anything")).toEqual({ state: "new", name: "Gala" });
  expect(briefDestination({ data: list, fetching: false }, "p2", "Gala", "anything")).toMatchObject({ state: "chosen", projectId: "p2" });
  const unnamed = briefDestination({ data: [], fetching: false }, "", " ", "anything");
  expect(destinationKnown(unnamed)).toBe(false);
  expect(destinationReason(unnamed)).toBe("Name the new project first.");
});
