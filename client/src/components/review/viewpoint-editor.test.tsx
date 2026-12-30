import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { ViewpointEditor, type ReviewViewpoint } from "./viewpoint-editor";

const at = { x: 0, y: 1.6, z: 5 }, target = { x: 0, y: 1, z: 0 };
const stop = (id: string, name: string): ReviewViewpoint => ({ id, name, position: at, target, fov: null });
const revisionOf = (list: ReviewViewpoint[]) => JSON.stringify(list.map((v) => [v.id, v.name]));
let stored: ReviewViewpoint[], puts: { revision?: string; viewpoints: ReviewViewpoint[] }[], instead: (() => Response | Promise<Response>) | null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const list = () => json({ viewpoints: stored, cameras: [], revision: revisionOf(stored) });
const keep = (viewpoints: ReviewViewpoint[]) => { stored = viewpoints.map((v, i) => ({ ...v, id: v.id ?? `vp-new-${i}` })); };

/** Refuses an outdated list, as the server does. */
beforeEach(() => {
  stored = [stop("vp-1", "Door")]; puts = []; instead = null;
  queryClient.clear();
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return list();
    const body = JSON.parse(String(init.body));
    puts.push(body);
    if (instead) { const answer = instead; instead = null; return answer(); }
    if (body.revision !== revisionOf(stored)) return json({ error: "The list was changed somewhere else in the meantime." }, 409);
    keep(body.viewpoints);
    return list();
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); Reflect.deleteProperty(Element.prototype, "scrollIntoView"); });

const names = () => screen.queryAllByRole("textbox").map((i) => (i as HTMLInputElement).value);
const rename = (to: string, i = 0) => fireEvent.change(screen.getAllByRole("textbox")[i], { target: { value: to } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function open() {
  render(<QueryClientProvider client={queryClient}><ViewpointEditor sceneId="s" camera={() => ({ position: at, target })} /></QueryClientProvider>);
  await waitFor(() => expect(names()).toEqual(stored.map((v) => v.name)));
}

it("refuses to write its older list back, and keeps what was typed until the owner chooses", async () => {
  await open();
  stored = [...stored, stop("vp-walk", "From the walk")];
  rename("Front door");
  press("Save stops");
  const notice = await screen.findByTestId("viewpoints-outdated");
  expect(notice.textContent).toContain("yours are not saved. They are still in the list above. Saved now: Door, From the walk.");
  expect(screen.getAllByRole("alert")).toEqual([notice]);
  expect([names(), stored.map((v) => v.name)]).toEqual([["Front door"], ["Door", "From the walk"]]);
  // Saving the same outdated list again is not offered.
  expect(screen.getByRole("button", { name: "Save stops" })).toHaveProperty("disabled", true);
  press("Discard mine and load the saved stops");
  expect(names()).toEqual(["Door", "From the walk"]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "Review stops" }));
  rename("Front door");
  press("Save stops");
  await waitFor(() => expect(stored.map((v) => v.name)).toEqual(["Front door", "From the walk"]));
});

it("replaces the saved stops only when told to, and asks again after yet another change", async () => {
  await open();
  stored = [stop("vp-2", "Second tab")];
  rename("Mine");
  press("Save stops");
  await screen.findByText(/Saved now: Second tab\./);
  stored = [stop("vp-3", "Third tab")];
  press("Replace the saved stops with mine");
  await screen.findByText(/Saved now: Third tab\./);
  expect([names(), stored.map((v) => v.name)]).toEqual([["Mine"], ["Third tab"]]);
  press("Replace the saved stops with mine");
  await waitFor(() => expect(stored.map((v) => v.name)).toEqual(["Mine"]));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("says why the saved stops were not replaced, and brings what it says into sight", async () => {
  const shown: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { shown.push(this.textContent ?? ""); };
  await open();
  stored = [stop("vp-2", "Second tab")];
  rename("Mine");
  press("Save stops");
  const notice = await screen.findByTestId("viewpoints-outdated");
  expect(shown.at(-1)).toContain("Saved now: Second tab.");
  expect(notice.textContent).not.toContain("changed somewhere else in the meantime");
  instead = () => json({ error: "Too many requests. Please try again later." }, 429);
  press("Replace the saved stops with mine");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Too many requests."));
  expect(shown.at(-1)).toBe("Too many requests. Please try again later.");
  instead = () => { throw new TypeError("Failed to fetch"); };
  press("Replace the saved stops with mine");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("could not be reached"));
  expect([names(), stored.map((v) => v.name)]).toEqual([["Mine"], ["Second tab"]]);
  stored = [stop("vp-3", "Third tab")];
  press("Replace the saved stops with mine");
  await waitFor(() => expect(shown.at(-1)).toContain("Saved now: Third tab."));
});

it("shows the list that came in once the typing is taken back", async () => {
  await open();
  rename("Typing");
  stored = [stop("vp-2", "Second tab")];
  await act(() => queryClient.invalidateQueries());
  await screen.findByText(/Saved now: Second tab\./);
  rename("Door");
  await waitFor(() => expect(names()).toEqual(["Second tab"]));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("does not take the field away from somebody who is still typing in it", async () => {
  await open();
  const field = screen.getByRole("textbox");
  field.focus();
  rename("Door left");
  stored = [stop("vp-2", "Second tab")];
  press("Save stops");
  await screen.findByText(/Saved now: Second tab\./);
  // " left" is deleted: for a moment the field reads as it was saved.
  rename("Door");
  expect([names(), document.activeElement]).toEqual([["Door"], field]);
  // Looking at another browser tab: a loss of focus to nowhere, while the field stays the active one.
  fireEvent.focusOut(field, { relatedTarget: null });
  expect([names(), document.activeElement]).toEqual([["Door"], field]);
  rename("Door right");
  expect([names(), document.activeElement]).toEqual([["Door right"], field]);
  expect(screen.getByRole("alert").textContent).toContain("Saved now: Second tab.");
  // Going to a button of the editor is not leaving it.
  rename("Door");
  const view = screen.getByRole("button", { name: "Look from Door" });
  act(() => view.focus());
  expect(names()).toEqual(["Door"]);
  act(() => view.blur());
  expect(names()).toEqual(["Second tab"]);
});

it("shows a list that comes in, unless something is being edited", async () => {
  await open();
  stored = [...stored, stop("vp-2", "Added elsewhere")];
  await act(() => queryClient.invalidateQueries());
  await waitFor(() => expect(names()).toEqual(["Door", "Added elsewhere"]));
  rename("Typing");
  stored = [];
  await act(() => queryClient.invalidateQueries());
  await screen.findByText(/Saved now: no stops\./);
  expect(names()).toEqual(["Typing", "Added elsewhere"]);
});

it("keeps what is typed while a save is under way", async () => {
  await open();
  let answer = () => {};
  instead = () => new Promise((resolve) => { answer = () => { keep(puts[0].viewpoints); resolve(list()); }; });
  rename("First");
  press("Save stops");
  await waitFor(() => expect(puts).toHaveLength(1));
  rename("Second");
  answer();
  await waitFor(() => expect(screen.getByRole("button", { name: "Save stops" })).toHaveProperty("disabled", false));
  expect([names(), screen.queryByRole("alert")]).toEqual([["Second"], null]);
  press("Save stops");
  await waitFor(() => expect(stored.map((v) => v.name)).toEqual(["Second"]));
});

it("sees that a save without an answer was stored, and says when one was not", async () => {
  await open();
  press("Add this view");
  instead = () => { keep(puts[0].viewpoints); throw new TypeError("Failed to fetch"); };
  press("Save stops");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save stops" }).textContent).toBe("Save stops"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save stops" })).toHaveProperty("disabled", true));
  expect([names(), screen.queryByRole("alert")]).toEqual([["Door", "Stop 2"], null]);
  rename("Entrance");
  instead = () => { throw new TypeError("Failed to fetch"); };
  press("Save stops");
  expect((await screen.findByRole("alert")).textContent).toContain("could not be reached");
  expect(names()).toEqual(["Entrance", "Stop 2"]);
});
