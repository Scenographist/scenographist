/** An answer read from the scene, and the worst seat it can show (#1368), with a synthetic server. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@shared/registrations";
import type { Scene } from "@shared/scene";
import { useSessionDesk } from "@/lib/session-desk";
import { CommandRail } from "../studio/command-rail";
import { viewportBridge } from "../studio/viewport-bridge";
import { Conversation } from "./conversation";

beforeEach(() => vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
afterEach(() => { cleanup(); viewportBridge.setView(null); vi.unstubAllGlobals(); });

const stalls = { id: "stalls", name: "Stalls", kind: "seating_block", group: "people", visible: true, locked: false, position: { x: 0, y: 1, z: 8 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 2, depth: 2, height: 1 },
  params: { section: "Stalls", rows: 2, seatsPerRow: 2, rowSpacing: 1, seatSpacing: 1, floorLevel: 0, risePerRow: 0, eyeHeight: 1.2, firstRow: "A", firstSeat: 1 } };
const scene = { id: "scene", projectId: "p", title: "Main stage", discipline: "stage", revision: 9, settings: {}, bounds: { width: 8, depth: 6, height: 4 }, objects: [stalls] } as unknown as Scene;
const at = "2026-12-28T10:00:00.000Z";
const message = (seq: number, over: object) => ({ seq, id: `m${seq}`, role: "assistant", text: "", createdAt: at, refs: [], operationId: null, files: [], event: null, ...over });
const WORST = "Row B, seat 2 sees least: 40% of the acting area. An estimate from the boxes and sizes in this scene.";
const worst = message(2, { text: WORST, event: { kind: "answer", sceneId: "scene", revision: 9, seat: { objectId: "stalls", row: "B", number: 2 } } });

function page(variant: "bar" | "overlay" = "bar", answers: object[] = [worst]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }), left = [...answers];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/ask")) return Response.json({ answer: left.shift(), waiting: null });
    if (url.includes("/messages")) return Response.json({ items: [message(1, { role: "user", text: "which seat sees least?" }), worst], next: null, total: 2 });
    if (url.endsWith("/draft")) return init?.method === "PUT" ? Response.json({ draft: { version: 1, text: "", refs: [] } }) : Response.json({ draft: { version: 0, text: "", refs: [] } });
    if (url.endsWith("/api/sessions/s1")) return Response.json({ session: { id: "s1", sceneId: "scene", title: "Check the stage", state: "active", createdAt: at, lastActiveAt: at }, proposal: null });
    return Response.json([]);
  }));
  let move: (next: Scene) => void = () => {};
  function Page() {
    const [now, setNow] = useState(scene), { desk } = useSessionDesk("u1", now, "s1"), state = useSyncExternalStore(desk!.subscribe, desk!.get);
    move = (next) => act(() => setNow(next));
    return <>
      <CommandRail scene={now} variant={variant} memory={desk!.memory} session={desk!} outcome={state.outcome} onOutcome={desk!.tell} onGhosts={() => {}} onApplied={() => {}} />
      <Conversation desk={desk!.key} sessionId="s1" undone={new Set()} undoing={false} onUndo={() => {}} />
    </>;
  }
  const view = render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
  const ask = (text: string) => { const field = screen.getByLabelText("Command"); fireEvent.change(field, { target: { value: text } }); fireEvent.submit(field.closest("form")!); };
  const bar = () => screen.getByTestId("ask-bar"), inBar = (name: string) => Array.from(bar().querySelectorAll("button")).find((b) => b.textContent === name);
  return { ...view, ask, inBar, client, move: (next: Scene) => move(next), said: () => screen.getByTestId("ask-status").textContent };
}

it("says a seat answer once, with its revision and a way to see that seat, and goes back to the view there was", async () => {
  const { ask, inBar, said } = page();
  const status = screen.getByTestId("ask-status"), heard: string[] = [];
  const observer = new MutationObserver(() => { if (status.textContent !== heard.at(-1)) heard.push(status.textContent!); });
  observer.observe(status, { childList: true, characterData: true, subtree: true });
  ask("which seat sees least?");
  await waitFor(() => expect(inBar("Show the worst seat")).toBeTruthy());
  expect(said()).toBe(`${WORST} Read from revision 9.`);
  expect(heard.filter((text) => text.includes(WORST))).toEqual([`${WORST} Read from revision 9.`]);
  observer.disconnect();
  inBar("Show the worst seat")!.focus();
  fireEvent.click(inBar("Show the worst seat")!);
  expect(viewportBridge.get().view).toMatchObject({ position: { x: 0.5, y: 1.2, z: 8.5 }, restore: true });
  expect(said()).toBe("You see the scene from row B, seat 2 · eye 1.20 m.");
  await waitFor(() => expect(document.activeElement).toBe(inBar("Back to your view")));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(viewportBridge.get().view).toBeNull();
  expect(said()).toBe("Back to the view you had.");
  await waitFor(() => expect(document.activeElement).toBe(inBar("Show the worst seat")));
});

it("has the seat in the conversation too, and says there when the scene has moved on or the seat is gone", async () => {
  const { move, said, ask } = page();
  const button = await screen.findByRole("button", { name: "Show the worst seat" });
  expect(screen.getByText("Read from revision 9.")).toBeTruthy();
  fireEvent.click(button);
  expect([button.textContent, !!viewportBridge.get().view]).toEqual(["Back to your view", true]);
  // A saved change ends the look: the seat may have moved.
  move({ ...scene, revision: 10 });
  expect([button.textContent, viewportBridge.get().view, said()]).toEqual(["Show the worst seat", null, ""]);
  expect(screen.getByText("Read from revision 9. The scene is at revision 10 now, so this may be out of date.")).toBeTruthy();
  // An answer that was read before that says so at once.
  ask("which seat sees least?");
  await waitFor(() => expect(said()).toBe(`${WORST} Read from revision 9. The scene has changed since then.`));
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Show the worst seat" })).toHaveLength(2));
  move({ ...scene, revision: 11, objects: [] });
  expect(screen.getByText("Its seat is not in the scene any more.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Show the worst seat" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Show the worst seat" }));
  expect([said(), viewportBridge.get().view]).toEqual(["That seat is not in the scene any more.", null]);
});

it("marks an answer on the bar as soon as the scene changes, and leaves the seat when something else takes the view", async () => {
  const { ask, inBar, said, move } = page("bar", [message(2, { text: "There is 1 object in this scene.", event: { kind: "answer", sceneId: "scene", revision: 9 } }), worst]);
  ask("how many objects are there?");
  await waitFor(() => expect(said()).toBe("There is 1 object in this scene. Read from revision 9."));
  expect(inBar("Close")).toBeTruthy();
  move({ ...scene, revision: 10 });
  expect(said()).toBe("There is 1 object in this scene. Read from revision 9. The scene has changed since then.");
  ask("which seat sees least?");
  await waitFor(() => expect(inBar("Show the worst seat")).toBeTruthy());
  fireEvent.click(inBar("Show the worst seat")!);
  const walk = { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, fov: 60 };
  act(() => viewportBridge.setView(walk));
  expect([said(), viewportBridge.get().view]).toEqual(["", walk]);
});

it("goes back to the seat that was open in a panel, also when the next question ends the look", async () => {
  const { ask, inBar, said } = page("bar", [worst, message(4, { text: "There is 1 object in this scene.", event: { kind: "answer", sceneId: "scene", revision: 9 } })]);
  const panel = { position: { x: 1, y: 1.2, z: 7 }, rotation: { x: 0, y: 0, z: 0 }, fov: 50, label: "Row A, seat 1" }, view = () => viewportBridge.get().view;
  viewportBridge.setView(panel);
  ask("which seat sees least?");
  await waitFor(() => expect(inBar("Show the worst seat")).toBeTruthy());
  fireEvent.click(inBar("Show the worst seat")!);
  expect(view()?.leave).toBeTruthy();
  fireEvent.click(inBar("Back to your view")!);
  expect([view(), said()]).toEqual([panel, "Back to the view you had."]);
  fireEvent.click(inBar("Show the worst seat")!);
  expect(view()?.leave).toBeTruthy();
  ask("how many objects are there?");
  await waitFor(() => expect(said()).toBe("There is 1 object in this scene. Read from revision 9."));
  expect(view()).toBe(panel);
});

it("keeps the answer on a card in the full workspace", async () => {
  const { ask } = page("overlay");
  ask("which seat sees least?");
  const card = await screen.findByRole("region", { name: "Answer" });
  expect(card.textContent).toContain(`${WORST} Read from revision 9.`);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(screen.getByRole("region", { name: "Answer" })).toBe(card);
});
