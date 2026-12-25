import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import type { BriefDraft } from "@shared/brief-draft";
import { SavedBrief } from "./saved-brief";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps text typed while a saved draft is being read", async () => {
  let reply!: (response: Response) => void;
  const fetch = vi.fn(() => new Promise<Response>(resolve => { reply = resolve; }));
  vi.stubGlobal("fetch", fetch);
  function Harness() {
    const [brief, setBrief] = useState("");
    return <>
      <textarea aria-label="Brief" value={brief} onChange={event => setBrief(event.target.value)} />
      <SavedBrief projectId="project-one" content={{ brief, discipline: "stage", references: [] }}
        onResume={draft => setBrief(draft.brief)} active={false} disabled={false} />
    </>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText("Saved draft and experience details"));
  fireEvent.click(screen.getByRole("button", { name: "Resume saved draft" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Brief" }), { target: { value: "Typed during the request" } });
  const stored: BriefDraft = {
    projectId: "project-one", version: 4, brief: "Previously saved",
    discipline: "stage", references: [], fields: { audience: "Families" }, updatedAt: "2026-01-01T00:00:00Z",
  };
  await act(async () => reply(Response.json(stored)));
  expect(screen.getByRole("textbox", { name: "Brief" })).toHaveProperty("value", "Typed during the request");
  expect(screen.getByText("Which draft version should you continue with?")).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Use saved version" }));
  expect(screen.getByRole("textbox", { name: "Brief" })).toHaveProperty("value", "Previously saved");
  expect(document.activeElement).toBe(screen.getByText("Saved draft and experience details"));
});

const saved: BriefDraft = {
  projectId: "project-one", version: 4, brief: "Lantern hall", discipline: "stage",
  references: [{ ref: { kind: "file", fileId: "plan" }, status: "available" }, { ref: { kind: "file", fileId: "photo" }, status: "available" }] as unknown as BriefDraft["references"],
  fields: { audience: "Families", dwell: "Ten minutes", access: "Step-free", deliverables: "Plan", units: "m" },
  fixedDimensions: { width: 12, depth: 8, height: 4 }, updatedAt: "2026-01-01T00:00:00Z",
};
/** A one-draft server: compare-and-set on the version, as the Worker does. */
function server(first: BriefDraft | null) {
  let stored = first;
  const puts: { baseVersion: number; brief: string; references: unknown[]; fields: object }[] = [];
  let hold: Promise<void> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    await hold;
    if (init?.method !== "PUT") return stored ? Response.json(stored) : new Response("{}", { status: 404 });
    const { baseVersion, mutationId: _m, references, ...body } = JSON.parse(String(init.body));
    puts.push({ baseVersion, references, ...body });
    if (baseVersion !== (stored?.version ?? 0)) return Response.json({ error: "stale", details: { draft: stored } }, { status: 409 });
    stored = { ...body, projectId: "project-one", version: baseVersion + 1, updatedAt: "", references: references.map((ref: object) => ({ ref, status: "available" })) };
    return Response.json({ draft: stored });
  }));
  return {
    puts, get stored() { return stored; }, set stored(next) { stored = next; },
    hold() { let go!: () => void; hold = new Promise(resolve => { go = resolve; }); return () => { hold = undefined; go(); }; },
  };
}
type Content = { brief: string; discipline: BriefDraft["discipline"]; references: BriefDraft["references"][number]["ref"][] };
let edit: (next: Partial<Content>) => void;
function Form() {
  const [content, setContent] = useState<Content>({ brief: "", discipline: "stage", references: [] });
  edit = next => setContent(current => ({ ...current, ...next }));
  return <>
    <output data-testid="content">{JSON.stringify(content)}</output>
    <SavedBrief projectId="project-one" content={content} active={false} disabled={false}
      onResume={draft => setContent({ brief: draft.brief, discipline: draft.discipline, references: draft.references.map(({ ref }) => ref) })} />
  </>;
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const content = () => JSON.parse(screen.getByTestId("content").textContent!) as Content;
const open = () => { render(<Form />); fireEvent.click(screen.getByText("Saved draft and experience details")); };
const WHICH = "Which draft version should you continue with?";

it.each<[string, () => void]>([
  ["the brief", () => edit({ brief: "Lantern hall, revised" })],
  ["the discipline", () => edit({ discipline: "film" })],
  ["the order of the references", () => edit({ references: [...content().references].reverse() })],
  ["a removed reference", () => edit({ references: content().references.slice(1) })],
  ...["Audience", "Dwell intent", "Access requirements", "Deliverables"].map((label): [string, () => void] =>
    [label, () => fireEvent.change(screen.getByLabelText(label), { target: { value: "" } })]),
  ["the units", () => fireEvent.change(screen.getByLabelText("Venue units"), { target: { value: "ft" } })],
])("asks before replacing a local change to %s", async (_name, change) => {
  const api = server(saved);
  open();
  await press("Resume saved draft");
  expect(screen.getByText("Saved draft reloaded.")).toBeTruthy();
  act(change);
  // Another tab changed something else meanwhile.
  api.stored = { ...saved, version: 5, fixedDimensions: { width: 14, depth: 8, height: 4 } };
  const mine = content();
  await press("Resume saved draft");
  expect(screen.getByText(WHICH)).toBeTruthy();
  expect(content()).toEqual(mine);
});

it("takes a newer draft without asking when nothing was changed here, and keeps its dimensions in the next save", async () => {
  const api = server(saved);
  open();
  await press("Resume saved draft");
  api.stored = { ...saved, version: 5, fixedDimensions: { width: 14, depth: 8, height: 4 } };
  await press("Resume saved draft");
  expect(screen.queryByText(WHICH)).toBeNull();
  await press("Save draft");
  expect(api.puts).toMatchObject([{ baseVersion: 5, fixedDimensions: { width: 14, depth: 8, height: 4 } }]);
});

it("never saves over a version the person was not shown, however often the server moves on", async () => {
  const api = server(saved);
  open();
  await press("Resume saved draft");
  act(() => edit({ brief: "Mine" }));
  api.stored = { ...saved, version: 5, brief: "Theirs, five" };
  await press("Save draft");
  expect(screen.getByText(WHICH)).toBeTruthy();
  api.stored = { ...saved, version: 6, brief: "Theirs, six" };
  await press("Save my edits over saved draft");
  expect(api.stored!.brief).toBe("Theirs, six");
  expect(content().brief).toBe("Mine");
  await press("Save my edits over saved draft");
  expect(api.puts.map(put => put.baseVersion)).toEqual([4, 5, 6]);
  expect(api.stored).toMatchObject({ version: 7, brief: "Mine" });
});

it("keeps what is typed while a save is pending, and still counts it as unsaved", async () => {
  const api = server(saved);
  open();
  await press("Resume saved draft");
  act(() => edit({ brief: "First" }));
  const go = api.hold();
  await press("Save draft");
  act(() => edit({ brief: "First and second" }));
  await act(async () => go());
  expect(api.stored).toMatchObject({ version: 5, brief: "First" });
  expect(content().brief).toBe("First and second");
  await press("Resume saved draft");
  expect(screen.getByText(WHICH)).toBeTruthy();
  expect(content().brief).toBe("First and second");
});

it("resumes without asking when this device kept only the brief and references of the same draft", async () => {
  server(saved);
  open();
  act(() => edit({ brief: saved.brief, references: saved.references.map(({ ref }) => ref) }));
  await press("Resume saved draft");
  expect(screen.getByText("Saved draft reloaded.")).toBeTruthy();
  expect(screen.getByLabelText("Audience")).toHaveProperty("value", "Families");
});

it.each<[string, () => void]>([
  ["another brief", () => edit({ brief: "Kept here only" })],
  ["references in another order", () => edit({ brief: saved.brief, references: saved.references.map(({ ref }) => ref).reverse() })],
  ["another audience", () => fireEvent.change(screen.getByLabelText("Audience"), { target: { value: "Schools" } })],
])("asks on a fresh form that holds %s", async (_name, change) => {
  server(saved);
  open();
  act(change);
  await press("Resume saved draft");
  expect(screen.getByText(WHICH)).toBeTruthy();
});
