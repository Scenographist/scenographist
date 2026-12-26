import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import type { BriefDraft } from "@shared/brief-draft";
import type { DraftContent } from "@/lib/brief-draft-client";
import { SavedBrief, type DraftBase } from "./saved-brief";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps text typed while a saved draft is being read", async () => {
  let reply!: (response: Response) => void;
  const fetch = vi.fn(() => new Promise<Response>(resolve => { reply = resolve; }));
  vi.stubGlobal("fetch", fetch);
  function Harness() {
    const [brief, setBrief] = useState("");
    return <>
      <textarea aria-label="Brief" value={brief} onChange={event => setBrief(event.target.value)} />
      <SavedBrief projectId="project-one" projectName="Opera" content={{ brief, discipline: "stage", references: [], fields: {} }}
        base={undefined} onBase={() => {}} onDetails={() => {}} onResume={draft => setBrief(draft.brief)} active={false} disabled={false} />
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
const blank: DraftContent = { brief: "", discipline: "stage", references: [], fields: {} };
let edit: (next: Partial<DraftContent>) => void;
/** As the page holds it. `from` is what this device kept when the form is opened again. */
function Form({ from = {} }: { from?: Partial<DraftContent> & { base?: DraftBase } }) {
  const { base: kept, ...typed } = from;
  const [content, setContent] = useState<DraftContent>({ ...blank, ...typed }), [base, setBase] = useState(kept);
  edit = next => setContent(current => ({ ...current, ...next }));
  return <>
    <output data-testid="content">{JSON.stringify(content)}</output>
    <output data-testid="base">{JSON.stringify(base ?? null)}</output>
    <SavedBrief projectId="project-one" projectName="Opera" content={content} base={base} active={false} disabled={false} onBase={setBase}
      onDetails={({ fields, fixedDimensions }) => setContent(current => ({ ...current, fields, fixedDimensions }))}
      onResume={(draft, next) => { setBase(next); setContent({ brief: draft.brief, discipline: draft.discipline, references: draft.references.map(({ ref }) => ref),
        fields: draft.fields, fixedDimensions: draft.fixedDimensions }); }} />
  </>;
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const content = () => JSON.parse(screen.getByTestId("content").textContent!) as DraftContent;
const base = () => (JSON.parse(screen.getByTestId("base").textContent!) ?? undefined) as DraftBase | undefined;
const open = (from?: Parameters<typeof Form>[0]["from"]) => { render(<Form from={from} />); fireEvent.click(screen.getByText("Saved draft and experience details")); };
/** Leave the page and come back: the form starts again with what the page kept. */
const comeBack = () => { const kept = { ...content(), base: base() }; cleanup(); open(kept); };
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

it("saves an edit made before leaving the page with the details and size the draft had", async () => {
  const api = server(saved);
  open();
  await press("Resume saved draft");
  act(() => edit({ brief: "Lantern hall, two long benches" }));
  comeBack();
  expect(screen.getByLabelText("Audience")).toHaveProperty("value", "Families");
  await press("Save draft");
  expect(screen.queryByText(WHICH)).toBeNull();
  expect(api.stored).toMatchObject({ version: 5, brief: "Lantern hall, two long benches", fields: saved.fields, fixedDimensions: saved.fixedDimensions });
});

it("asks after coming back when the draft moved on, and takes it without asking when nothing was changed here", async () => {
  const api = server(saved);
  open();
  await press("Resume saved draft");
  api.stored = { ...saved, version: 5, brief: "Theirs" };
  comeBack();
  await press("Resume saved draft");
  expect(content().brief).toBe("Theirs");
  act(() => edit({ brief: "Mine" }));
  api.stored = { ...saved, version: 6, brief: "Theirs again" };
  comeBack();
  await press("Save draft");
  expect(screen.getByText(WHICH)).toBeTruthy();
  expect(api.stored!.brief).toBe("Theirs again");
  expect(content().brief).toBe("Mine");
});

it("a new brief saved over a draft keeps the details and dimensions it left empty, shows them and says so", async () => {
  const api = server(saved);
  open({ brief: "A new brief", fields: { audience: "Schools" } });
  await press("Save draft");
  expect(screen.getByText("Opera already has a saved draft. Your current edits are kept.")).toBeTruthy();
  expect(api.stored).toEqual(saved);
  await press("Save my edits over saved draft");
  expect(api.stored).toMatchObject({ version: 5, brief: "A new brief", references: [], fields: { ...saved.fields, audience: "Schools" }, fixedDimensions: saved.fixedDimensions });
  expect(screen.getByLabelText("Access requirements")).toHaveProperty("value", "Step-free");
  expect(screen.getByText("Draft saved. Details and dimensions this form did not have are kept from the saved draft.")).toBeTruthy();
  expect(screen.getByText(/Fixed dimensions 12\.0 m × 8\.0 m × 4\.0 m/)).toBeTruthy();
  // The form is on that version now: a detail emptied by hand stays empty.
  fireEvent.change(screen.getByLabelText("Access requirements"), { target: { value: "" } });
  await press("Save draft");
  expect(api.stored!.fields).not.toHaveProperty("access", "Step-free");
  expect(screen.getByText("Draft saved.")).toBeTruthy();
});

it("fills the empty details from the version that is saved over, not from one that was overtaken", async () => {
  const api = server(saved);
  open({ brief: "A new brief" });
  await press("Save draft");
  // Another tab saves between the question and the answer.
  api.stored = { ...saved, version: 5, fields: { ...saved.fields, audience: "Trade visitors" } };
  await press("Save my edits over saved draft");
  expect(screen.getByRole("alert").textContent).toContain("A newer draft is available.");
  expect(content().fields).toEqual({});
  await press("Save my edits over saved draft");
  expect(api.stored).toMatchObject({ version: 6, brief: "A new brief", fields: { ...saved.fields, audience: "Trade visitors" } });
  expect(screen.getByLabelText("Audience")).toHaveProperty("value", "Trade visitors");
});

it("does not ask about a draft that already says the same: the page was left before the reply", async () => {
  const api = server(saved);
  open();
  await press("Resume saved draft");
  act(() => edit({ brief: "Lantern hall, two long benches" }));
  api.stored = { ...saved, version: 5, brief: "Lantern hall, two long benches" };
  comeBack();
  await press("Save draft");
  expect(screen.queryByText(WHICH)).toBeNull();
  expect(screen.getByText("Draft saved.")).toBeTruthy();
  expect(base()!.version).toBe(5);
  expect(api.stored!.version).toBe(5);
});

it("resumes without asking when only the details are missing from the same text", async () => {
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
  ["another discipline", () => edit({ brief: saved.brief, references: saved.references.map(({ ref }) => ref), discipline: "film" })],
  ["none of its references", () => edit({ brief: saved.brief })],
])("asks on a fresh form that holds %s", async (_name, change) => {
  server(saved);
  open();
  act(change);
  await press("Resume saved draft");
  expect(screen.getByText(WHICH)).toBeTruthy();
});

it("takes the draft without asking when the form was cleared, whatever its discipline", async () => {
  server(saved);
  open();
  await press("Resume saved draft");
  act(() => edit({ ...blank, discipline: "film" }));
  await press("Resume saved draft");
  expect(screen.queryByText(WHICH)).toBeNull();
  expect(content()).toMatchObject({ brief: saved.brief, discipline: "stage" });
});

it("asks after coming back when Film was set to Stage here", async () => {
  const film: BriefDraft = { ...saved, discipline: "film" };
  server(film);
  open();
  await press("Resume saved draft");
  act(() => edit({ discipline: "stage" }));
  comeBack();
  await press("Resume saved draft");
  expect(screen.getByText(WHICH)).toBeTruthy();
  expect(content().discipline).toBe("stage");
});

it("saving over a newer draft keeps what was added there, and removes what was emptied here", async () => {
  const api = server({ ...saved, fields: { audience: "Families", dwell: "Ten minutes" }, fixedDimensions: undefined });
  open();
  await press("Resume saved draft");
  act(() => edit({ brief: "Mine" }));
  fireEvent.change(screen.getByLabelText("Dwell intent"), { target: { value: "" } });
  api.stored = { ...saved, version: 5, brief: "Theirs", fields: { ...saved.fields, audience: "Trade visitors" } };
  await press("Save draft");
  await press("Save my edits over saved draft");
  // What the form shows is what is saved.
  expect(api.stored).toMatchObject({ version: 6, brief: "Mine", fields: { audience: "Families", access: "Step-free", deliverables: "Plan", units: "m" }, fixedDimensions: saved.fixedDimensions });
  expect(api.stored!.fields).not.toHaveProperty("dwell", "Ten minutes");
  expect(content().fields.access).toBe("Step-free");
  fireEvent.click(screen.getByRole("button", { name: "Remove fixed dimensions" }));
  await press("Save draft");
  expect(api.stored!.fixedDimensions).toBeUndefined();
});

it("does not ask about its own first save when the page was left before the reply, and stays with the project from the press", async () => {
  const api = server(null);
  open({ brief: "A new brief" });
  const go = api.hold();
  await press("Save draft");
  expect(base()).toMatchObject({ projectId: "project-one", version: 0 });
  comeBack();
  await act(async () => go());
  await press("Save draft");
  expect(screen.queryByText(WHICH)).toBeNull();
  expect(screen.getByText("Draft saved.")).toBeTruthy();
  expect(base()!.version).toBe(1);
});

it("a retry that was lost on the way does not claim the newer text, nor bring back an emptied detail", async () => {
  const api = server(saved), online = globalThis.fetch;
  open({ brief: "Mine", fields: { audience: "Schools" } });
  await press("Save draft");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
  await press("Save my edits over saved draft");
  expect(screen.getByRole("alert").textContent).toContain("not acknowledged");
  act(() => edit({ brief: "Mine and more" }));
  fireEvent.change(screen.getByLabelText("Audience"), { target: { value: "" } });
  vi.stubGlobal("fetch", online);
  await press("Retry draft save");
  expect(api.stored!.brief).toBe("Mine");
  expect(screen.getByText("Draft saved. Details and dimensions this form did not have are kept from the saved draft. Save again to keep your newer edits.")).toBeTruthy();
  expect(content()).toMatchObject({ brief: "Mine and more", fields: { audience: "", access: "Step-free" } });
});

it("asks on a fresh form with the same text when the draft is Film and the form still says Stage", async () => {
  server({ ...saved, discipline: "film" });
  open({ brief: saved.brief, references: saved.references.map(({ ref }) => ref) });
  await press("Resume saved draft");
  expect(screen.getByText(WHICH)).toBeTruthy();
});
