import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BriefDraft } from "@shared/brief-draft";
import { referenceConflicts, type BriefReferenceAssertion } from "@shared/brief-reference-evidence";
import { ReferenceConflicts } from "./reference-conflicts";

const digest = "a".repeat(64);
const region = { left: 0, top: 0, right: 1, bottom: 1 };
const source = (id: string, metres: number, extra: Partial<BriefReferenceAssertion> = {}): BriefReferenceAssertion => ({
  id, digest, draftRevision: 1, status: "suggested", confidence: "unverified", outputIds: ["opening"],
  locator: { kind: "pdf", fileId: digest, page: 3, region },
  intent: { role: "dimension", axis: "width", metres, metresPerUnit: 1 }, ...extra,
});
const draftOf = (...assertions: BriefReferenceAssertion[]): BriefDraft => ({
  projectId: "p", version: 4, brief: "", discipline: null, references: [], fields: {}, updatedAt: "",
  assertions, assertionConflicts: referenceConflicts(assertions),
});
const plan = source("plan", 2, { status: "confirmed" });
const sketch = source("sketch", 2.2, { locator: { kind: "brief-text", start: 0, end: 5 } });

function setup(draft: BriefDraft, ...answers: (Response | Error)[]) {
  const bodies: any[] = [], onDraft = vi.fn(), onStale = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const answer = answers.shift()!;
    if (answer instanceof Error) throw answer;
    return answer;
  }));
  render(<ReferenceConflicts projectId="p" draft={draft} disabled={false} onDraft={onDraft} onStale={onStale} />);
  return { bodies, onDraft, onStale };
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("treats the confirmed source as current whichever order they were bound, and sends one decision with the reason", async () => {
  const next = draftOf({ ...plan, status: "dismissed" }, { ...sketch, status: "confirmed" });
  const { bodies, onDraft } = setup(draftOf(sketch, plan), Response.json({ draft: next, replayed: false }));
  expect(screen.getByRole("button", { name: "Keep current · 2.00 m" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: " Measured on site " } });
  press("Propose change · 2.20 m");
  await waitFor(() => expect(onDraft).toHaveBeenCalledWith(next));
  expect(bodies).toEqual([{ baseVersion: 4, mutationId: expect.any(String),
    change: { kind: "resolve", keep: "sketch", drop: "plan", rationale: "Measured on site" } }]);
  const status = await screen.findByRole("status");
  expect(status.textContent).toContain("2.20 m from Brief excerpt confirmed. 2.00 m is dismissed");
  expect(document.activeElement).toBe(status);
});

it("retries an unacknowledged decision as the same mutation, and a different one as a new mutation", async () => {
  const { bodies, onDraft } = setup(draftOf(plan, sketch), new Error("offline"), new Response("", { status: 502 }), new Error("offline"));
  for (const [n, name] of Array.from(["Keep current · 2.00 m", "Keep current · 2.00 m", "Propose change · 2.20 m"].entries())) {
    press(name);
    await waitFor(() => expect(bodies).toHaveLength(n + 1));
    expect((await screen.findByRole("alert")).textContent).toContain("not acknowledged");
  }
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[2].mutationId).not.toBe(bodies[0].mutationId);
  expect(onDraft).not.toHaveBeenCalled();
});

it("hands a newer draft back, but shows a refusal about the sources in place", async () => {
  const current = draftOf(plan);
  const { onStale } = setup(draftOf(plan, sketch),
    Response.json({ error: "Changed", details: { draft: current } }, { status: 409 }),
    Response.json({ error: "This conflicts with a confirmed dimension", details: [] }, { status: 409 }));
  press("Keep current · 2.00 m");
  await waitFor(() => expect(onStale).toHaveBeenCalledWith(current));
  press("Keep current · 2.00 m");
  expect(await screen.findByText("This conflicts with a confirmed dimension")).toBeTruthy();
  expect(onStale).toHaveBeenCalledOnce();
});

it("never offers a photo as the dimension", () => {
  setup(draftOf(plan, source("photo", 2.2, { locator: { kind: "image", fileId: digest, region } })));
  expect((screen.getByRole("button", { name: "Propose change · 2.20 m" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/A photo cannot set a dimension/)).toBeTruthy();
});
