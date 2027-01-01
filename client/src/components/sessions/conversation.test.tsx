/** The conversation panel (#1368), against a synthetic server. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { guidedTools } from "../studio/guided-studio.fixture";
import type { PrecisionAt } from "../studio/precision-panel";
import { GuidedStudio } from "../studio/guided-studio";
import { Conversation } from "./conversation";

vi.mock("../studio/viewport", () => ({ Viewport: () => <div data-testid="viewport" /> }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const message = (seq: number, role: "user" | "assistant", text: string, event: unknown = null) => ({ seq, id: `m${seq}`, role, text, createdAt: "2026-12-27T10:00:00.000Z", refs: [], operationId: null, files: [], event });
const later = [message(3, "user", "widen it"), message(4, "assistant", "Opening, width 2 m to 2.2 m", { kind: "proposal", proposalId: "p", outcome: "applied" }),
  message(5, "assistant", "Applied: Opening, width 2 m to 2.2 m", { kind: "applied", proposalId: "p", commandId: "c1" }), message(6, "assistant", "Applied: Bench, new material", { kind: "applied", proposalId: "q", commandId: "c2" }),
  message(7, "assistant", "Undone", { kind: "undone", commandId: "c2" }), message(8, "assistant", "Bench, width 1 m to 2 m", { kind: "proposal", proposalId: "r", outcome: null })];
function talk(answer: (url: string) => Response, undone = new Set<string>()) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => answer(url)));
  const onUndo = vi.fn(), client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Conversation sessionId="s1" undone={undone} undoing={false} onUndo={onUndo} /></QueryClientProvider>);
  return { onUndo, client };
}
const pages = (url: string) => Response.json(url.includes("cursor=3") ? { items: [message(1, "user", "warmer"), message(2, "assistant", "I can't read that yet.")], next: null, total: 8 } : { items: later, next: "3", total: 8 });

it("shows what was asked, what came of it, and Undo only on a change that is still applied", async () => {
  const { onUndo } = talk(pages);
  const list = await screen.findByRole("list", { name: "What was said" });
  await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(6));
  const rows = within(list).getAllByRole("listitem").map((row) => row.textContent);
  expect(rows[1]).toMatch(/Proposed change.*applied$/);
  expect(rows[3]).toMatch(/undone$/);
  expect(rows[5]).toMatch(/waiting for you$/);
  const undo = within(list).getAllByRole("button");
  expect(undo.map((button) => button.getAttribute("aria-label"))).toEqual(["Undo Applied: Opening, width 2 m to 2.2 m"]);
  fireEvent.click(undo[0]);
  expect(onUndo).toHaveBeenCalledExactlyOnceWith("c1");
  expect(document.activeElement).toBe(list);

  fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
  await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(8));
  expect(within(list).getAllByRole("listitem")[0].textContent).toContain("warmer");
  expect(screen.queryByRole("button", { name: "Show earlier messages" })).toBeNull();
});

it("keeps what is shown when a new reading fails, and can try again", async () => {
  let down = true;
  talk((url) => (down ? Response.json({ error: "busy" }, { status: 503 }) : pages(url)));
  expect((await screen.findByRole("alert")).textContent).toContain("The conversation could not be read. busy");
  down = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("widen it");
  expect(screen.queryByRole("alert")).toBeNull();
});

const scene = { id: "s", projectId: "p", title: "Gallery A", discipline: "stage", revision: 1, settings: {}, bounds: { width: 8, depth: 6, height: 4 }, objects: [] } as unknown as Scene;
/** The page's part: one place for Precision and the conversation. */
function Studio({ mobile }: { mobile: boolean }) {
  const [open, setOpen] = useState(false), [at, setAt] = useState<PrecisionAt | null>(null);
  return <GuidedStudio scene={scene} selected={[]} tool="select" mobile={mobile} onSelect={() => {}} setSelected={() => {}} onEdit={() => {}} disabled={false} assetUrl={(key) => key}
    history={{ pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {} }} connection="live" view="perspective" onViewChange={() => {}} onCamera={() => {}} onWorkspace={() => {}} onNext={() => {}}
    tools={guidedTools()} placeKeyAvailable guidedRef={{ current: null }} panels={{ groups: null, fields: () => null, keepFields: false, units: null, siteCount: 0 }} ask={<input aria-label="Command" />}
    precision={at} onPrecision={(next) => { setAt(next); if (next) setOpen(false); }} talk={{ name: "The reveal", open, onOpen: (next) => { setOpen(next); if (next) setAt(null); }, onClose: () => setOpen(false), content: <p>What was said</p> }} />;
}
const wrapped = (mobile: boolean) => <QueryClientProvider client={new QueryClient()}><Studio mobile={mobile} /></QueryClientProvider>;

it("shares its place beside the scene with Precision, and gives the focus back", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  render(wrapped(false));
  expect(screen.getByTestId("session-name").textContent).toBe("Session: The reveal");
  const button = screen.getByRole("button", { name: "Conversation" }), panel = (name: string) => screen.queryByRole("complementary", { name });
  fireEvent.click(button);
  expect(document.activeElement).toBe(within(panel("Conversation")!).getByRole("heading"));
  fireEvent.click(screen.getByRole("button", { name: "Precision" }));
  expect([panel("Conversation"), !!panel("Precision")]).toEqual([null, true]);
  fireEvent.click(button);
  expect([!!panel("Conversation"), panel("Precision")]).toEqual([true, null]);
  fireEvent.click(screen.getByRole("button", { name: "Close the conversation" }));
  await waitFor(() => expect(document.activeElement).toBe(button));
  expect(panel("Conversation")).toBeNull();
});

it("is in a phone's Ask sheet, over the field, which keeps its words", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const view = render(wrapped(true));
  fireEvent.click(screen.getByRole("button", { name: "Scene tools" }));
  fireEvent.click(screen.getByRole("button", { name: /^Conversation/ }));
  await screen.findByText("What was said");
  const field = screen.getByLabelText("Command") as HTMLInputElement;
  field.value = "typed";
  expect(field.closest("[hidden]")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to Ask" }));
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect([field.value, field.closest("[hidden]"), screen.queryByText("What was said")]).toEqual(["typed", null, null]);
  await act(async () => view.unmount());
});
