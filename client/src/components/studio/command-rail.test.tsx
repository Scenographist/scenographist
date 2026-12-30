import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { Scene, SceneObject } from "@shared/scene";
import { registerShortcut } from "@/lib/shortcuts";
import { useRef, useState, useSyncExternalStore } from "react";
import { sessionDesk } from "@/lib/session-desk";
import { CommandRail, railExtras, type Applied, type Proposal, type RailMemory, type RailOutcome } from "./command-rail";
import type { ViewportExtras } from "./viewport";

const object = (id: string, name: string, y = 0.5): SceneObject => ({
  id,
  parentId: null,
  name,
  group: "set",
  role: "",
  kind: "platform",
  params: { deckThickness: 0.1 },
  position: { x: 0, y, z: 0 },
  size: { width: 6, depth: 6, height: 0.4 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  provenance: "exact",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
});
const scene: Scene = {
  id: "scene",
  projectId: "project",
  title: "Orbital Opera",
  discipline: "stage",
  revision: 3,
  settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [object("truss", "Ring truss", 9), object("a", "Stepped platform A"), object("b", "Stepped platform B")],
};
const proposal: Proposal = {
  revision: 3,
  discarded: 0,
  rows: [
    {
      kind: "operation",
      index: 0,
      call: { tool: "move", input: { id: "truss", position: { x: 0, y: 7.5, z: 0 } } },
      tool: "move",
      objectId: "truss",
      objectName: "Ring truss",
      op: { type: "move", id: "truss", position: { x: 0, y: 7.5, z: 0 } },
      changes: [{ field: "height", before: 9, after: 7.5, unit: "m" }],
      credits: 0,
      free: true,
    },
    {
      kind: "operation",
      index: 1,
      call: { tool: "regenerate", input: { id: "a", quality: "final" } },
      tool: "regenerate",
      objectId: "a",
      objectName: "Stepped platform A",
      op: null,
      changes: [{ field: "model", before: "blockout", after: "new final candidate", unit: null }],
      credits: 30,
      free: false,
    },
    {
      kind: "blocked",
      index: 2,
      call: { tool: "move", input: { id: "b", position: { x: 0, y: 2, z: 0 } } },
      tool: "move",
      objectId: "b",
      objectName: "Stepped platform B",
      reason: "Stepped platform B is locked: move refused",
      violation: { code: "object-locked" },
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      const body = url.endsWith("/propose")
        ? proposal
        : { command: { id: "cmd_1" }, summary: "move Ring truss, height 9.0 m to 7.5 m, free", takeId: "t", takeName: "Take 2" };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  const ghosts: (ViewportExtras | undefined)[] = [];
  const applied = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CommandRail scene={scene} onGhosts={(g) => ghosts.push(g)} onApplied={applied} />
    </QueryClientProvider>,
  );
  return { calls, ghosts, applied, input: screen.getByLabelText("Command") as HTMLInputElement };
}

it("proposes rows with costs, disables locked rows, ghosts checked rows and applies only those", async () => {
  const { calls, ghosts, applied, input } = setup();
  fireEvent.change(input, { target: { value: "lower the ring truss by 1.5 m" } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByLabelText("Proposed operations");
  expect(screen.getByText(/height 9\.0 m → 7\.5 m/)).toBeTruthy();
  expect(screen.getByText("free")).toBeTruthy();
  expect(screen.getByText("30 credits")).toBeTruthy();
  const locked = screen.getByLabelText("move Stepped platform B") as HTMLInputElement;
  expect(locked.disabled).toBe(true);
  expect(screen.getByText("Stepped platform B is locked: move refused")).toBeTruthy();
  // No avatars or bubbles: the rail is a list, not a chat transcript.
  expect(document.querySelector("img")).toBeNull();

  // Both proposed operations are checked and have ghosts.
  const world = new THREE.Scene();
  const cleanupGhosts = ghosts.at(-1)!({ world } as never);
  expect(world.children.filter((c) => c.userData.ghost)).toHaveLength(2);
  (cleanupGhosts as () => void)();
  // Unchecking the paid row removes its ghost.
  fireEvent.click(screen.getByLabelText("regenerate Stepped platform A"));
  const second = new THREE.Scene();
  ghosts.at(-1)!({ world: second } as never);
  expect(second.children.map((c) => c.userData.ghost)).toEqual(["truss"]);

  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(applied).toHaveBeenCalled());
  expect(calls.at(-1)!.body).toEqual({
    instruction: "lower the ring truss by 1.5 m",
    calls: [proposal.rows[0].kind === "operation" ? proposal.rows[0].call : null],
    guard: { operationId: expect.any(String), baseRevision: 3 },
  });
  // Applying or discarding clears the ghosts.
  expect(ghosts.at(-1)).toBeUndefined();
});

it("Discard removes the card and the ghosts without a request", async () => {
  const { calls, ghosts, input } = setup();
  fireEvent.change(input, { target: { value: "lower the truss" } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Discard"));
  expect(screen.queryByLabelText("Proposed operations")).toBeNull();
  expect(ghosts.at(-1)).toBeUndefined();
  expect(calls).toHaveLength(1);
});

it("@ lists scene objects and sends the chosen id; / lists palette actions", async () => {
  const run = vi.fn();
  const off = registerShortcut({ id: "rail-test-action", label: "Open Takes test", key: "", run });
  const { calls, input } = setup();
  fireEvent.change(input, { target: { value: "raise @stepped" } });
  const options = screen.getAllByRole("option").map((o) => o.textContent);
  expect(options).toEqual(["Stepped platform A platform", "Stepped platform B platform"]);
  fireEvent.click(screen.getAllByRole("option")[1]);
  expect(input.value).toBe("raise @Stepped platform B ");
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].body).toEqual({ instruction: "raise @Stepped platform B", mentions: ["b"] });

  fireEvent.change(input, { target: { value: "/takes test" } });
  const action = screen.getByRole("option", { name: /Open Takes test/ });
  act(() => fireEvent.click(action));
  expect(run).toHaveBeenCalled();
  off();
});

it("draws no ghost when nothing is checked", () => {
  expect(railExtras(scene, [])).toBeUndefined();
});

/** A rail whose fetch answers from a queue of replies; unanswered calls stay pending. */
function controlled() {
  const calls: { url: string; body: unknown }[] = [];
  const waiting: ((r: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Promise<Response>((resolve) => waiting.push(resolve));
    }),
  );
  const answer = async (body: unknown, status = 200) => {
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    await act(async () => waiting.shift()!(new Response(JSON.stringify(body), { status })));
  };
  const applied = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CommandRail scene={scene} onGhosts={() => {}} onApplied={applied} />
    </QueryClientProvider>,
  );
  const input = screen.getByLabelText("Command") as HTMLInputElement;
  const submit = async (text: string) => {
    const before = calls.length;
    fireEvent.change(input, { target: { value: text } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(calls.length).toBe(before + 1));
  };
  return { calls, answer, applied, input, submit };
}

it("@ and / pickers move with ↑/↓, pick with Enter, and Escape closes without clearing the text", async () => {
  const run = vi.fn();
  const off = [
    registerShortcut({ id: "rail-test-one", label: "Takes test one", key: "", run: () => {} }),
    registerShortcut({ id: "rail-test-two", label: "Takes test two", key: "", run }),
  ];
  const { calls, input } = setup();
  fireEvent.change(input, { target: { value: "raise @step" } });
  expect(input.getAttribute("aria-activedescendant")).toBe("command-rail-option-0");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const options = screen.getAllByRole("option");
  // The listbox owns its options directly: the list items are presentational.
  expect(screen.getByRole("listbox").querySelectorAll("li:not([role=presentation])")).toHaveLength(0);
  expect(options[1].getAttribute("aria-selected")).toBe("true");
  expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("raise @Stepped platform B ");
  expect(calls).toHaveLength(0);
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].body).toEqual({ instruction: "raise @Stepped platform B", mentions: ["b"] });

  fireEvent.change(input, { target: { value: "raise @step" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(input.value).toBe("raise @step");

  fireEvent.change(input, { target: { value: "/takes test" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.submit(input.closest("form")!);
  expect(run).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("");
  off.forEach((fn) => fn());
});

it("Send submits the same request as Enter and is off while the text is empty", async () => {
  const { calls, input } = setup();
  const send = screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  fireEvent.change(input, { target: { value: "lower the truss" } });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toEqual({ url: "/api/scenes/scene/commands/propose", body: { instruction: "lower the truss", mentions: [] } });
});

it("loading: repeats the instruction, blocks a second submit, and Escape cancels a late response", async () => {
  const { calls, answer, input, submit } = controlled();
  await submit("lower the truss");
  expect(screen.getByRole("status").textContent).toBe("Reading “lower the truss”… · Esc cancels");
  fireEvent.submit(input.closest("form")!);
  expect(calls).toHaveLength(1);
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  await answer(proposal);
  expect(screen.queryByLabelText("Proposed operations")).toBeNull();
  expect(input.value).toBe("lower the truss");
});

it("failed: keeps the text and the previous card, Retry re-sends the same body, Apply sends the card's own instruction", async () => {
  const { calls, answer, applied, submit } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  await submit("also raise @step");
  await answer({ error: "Planner unavailable" }, 503);
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("your text is kept and the previous proposal is still above");
  expect(screen.getByText(/Previous proposal · kept for “lower the truss”/)).toBeTruthy();
  expect((screen.getByLabelText("Command") as HTMLInputElement).value).toBe("also raise @step");

  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2].body).toEqual(calls[1].body);
  await answer({ error: "Planner unavailable" }, 503);

  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(4));
  expect((calls[3].body as { instruction: string }).instruction).toBe("lower the truss");
  await answer({ command: { id: "c" }, summary: "", takeId: "t", takeName: "Take 2" });
  expect(applied).toHaveBeenCalled();
});

it("proposal: counts the selection, labels Apply, applies with Ctrl+Enter, and shows the ghost legend only with a checked row", async () => {
  const { calls, input } = setup();
  fireEvent.change(input, { target: { value: "lower the truss" } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByLabelText("Proposed operations");
  expect(screen.getByText(/^2 of 2 selected/)).toBeTruthy();
  const apply = screen.getByText("Apply selected").closest("button")!;
  expect(apply.textContent).toContain("Apply selected · 2");
  expect(screen.getByTestId("ghost-legend").textContent).toBe("Dashed outlines in the viewport are proposed, not applied.");

  fireEvent.click(screen.getByLabelText("regenerate Stepped platform A"));
  expect(screen.getByText(/^1 of 2 selected/)).toBeTruthy();
  expect(apply.textContent).toContain("Apply selected · 1");
  fireEvent.click(screen.getByLabelText("move Ring truss"));
  expect(screen.queryByTestId("ghost-legend")).toBeNull();
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  expect(calls).toHaveLength(1);

  fireEvent.click(screen.getByLabelText("move Ring truss"));
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1].body).toEqual({
    instruction: "lower the truss",
    calls: [proposal.rows[0].kind === "operation" ? proposal.rows[0].call : null],
    guard: { operationId: expect.any(String), baseRevision: 3 },
  });
});

it("apply: a retry after a lost response reuses its operation id; a different selection gets a new one", async () => {
  const { calls, answer, submit } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  const operation = (n: number) => (calls[n].body as { guard: { operationId: string } }).guard.operationId;
  const apply = async (n: number, status = 502) => {
    fireEvent.click(screen.getByText("Apply selected"));
    await waitFor(() => expect(calls).toHaveLength(n + 1));
    await answer({ error: "Synthetic answer" }, status);
  };
  await apply(1);
  // Nobody knows what the first one did, so only that same request can be sent until there is an answer.
  expect(screen.getByLabelText("regenerate Stepped platform A").getAttribute("aria-disabled")).toBe("true");
  await apply(2);
  expect(operation(2)).toBe(operation(1));
  // While the answer is not known the selection stays: another one could not tell what became of it.
  const paid = screen.getByLabelText("regenerate Stepped platform A") as HTMLInputElement;
  fireEvent.click(paid);
  expect(paid.checked).toBe(true);
  expect(screen.getByTestId("apply-state").textContent).toContain("this may already be applied");
  // A rate limit comes before the server has looked for the request.
  await apply(3, 429);
  fireEvent.click(paid);
  expect(paid.checked).toBe(true);
  await apply(4, 422);
  expect(operation(4)).toBe(operation(1));
  fireEvent.click(paid);
  await apply(5);
  expect(operation(5)).not.toBe(operation(1));
});

it("apply: a stale preview says nothing was applied and Retry asks for a fresh one", async () => {
  const { calls, answer, submit } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(2));
  await answer({ error: "The scene changed since this preview.", details: { revision: 4 } }, 409);
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("The scene changed since this preview. Nothing was applied");
  expect((screen.getByLabelText("Command") as HTMLInputElement).value).toBe("lower the truss");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2].body).toEqual(calls[0].body);
});

it("apply: names what did not start, keeps only that in the card, and applies it as a new command", async () => {
  const { calls, answer, submit, applied } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(2));
  const first = calls[1].body as { guard: { operationId: string }; prices: unknown };
  expect(first.prices).toEqual([{ credits: 30, provider: "unknown" }]);
  await answer({
    command: { id: "cmd_1" }, restRevision: 5, summary: "move Ring truss", takeId: "t", takeName: "Take 2",
    notStarted: [{ index: 1, objectId: "a", objectName: "Stepped platform A", reason: "There are not enough credits for this." }],
  }, 201);
  expect(applied).toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe("Started: Ring truss. Not started: Stepped platform A (There are not enough credits for this).");
  expect(screen.queryByLabelText("move Ring truss")).toBeNull();
  expect(screen.getByLabelText("regenerate Stepped platform A")).toHaveProperty("checked", true);
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(3));
  const second = calls[2].body as { calls: { tool: string }[]; guard: { operationId: string; baseRevision: number } };
  expect(second.calls.map((c) => c.tool)).toEqual(["regenerate"]);
  expect(second.guard.baseRevision).toBe(5);
  expect(second.guard.operationId).not.toBe(first.guard.operationId);
});

it("apply: does not offer again what may have started", async () => {
  const { calls, answer, submit } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(2));
  await answer({
    command: { id: "cmd_1" }, restRevision: 5, summary: "", takeId: null, takeName: null,
    notStarted: [{ index: 1, objectId: "a", objectName: "Stepped platform A", reason: "It could not be checked whether this started.", unknown: true }],
  }, 201);
  expect(screen.getByRole("alert").textContent).toContain("Not known: Stepped platform A");
  expect(screen.queryByLabelText("Proposed operations")).toBeNull();
});

it("apply: shows a changed price in the card, and sends that one when applied again", async () => {
  const { calls, answer, submit } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(2));
  await answer({ error: "The price or its provider changed.", details: { reason: "price_changed", credits: 40, prices: [{ credits: 40, provider: "tripo" }] } }, 409);
  expect(screen.getByRole("alert").textContent).toContain("changed");
  expect(screen.getByText("40 credits · tripo")).toBeTruthy();
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect((calls[2].body as { prices: unknown }).prices).toEqual([{ credits: 40, provider: "tripo" }]);
});

it("apply: a paid command without an answer says how to see what started", async () => {
  const { calls, answer, submit } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(2));
  await answer("", 502);
  expect(screen.getByRole("alert").textContent).toContain("Apply again to see what started. Nothing is started or paid twice.");
});

it("apply: without a known result, sends the same request again whatever was ticked or typed since", async () => {
  const { calls, answer, submit, applied, input } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(2));
  // Unticked while the answer was on its way.
  fireEvent.click(screen.getByLabelText("move Ring truss"));
  await answer("", 502);
  expect(screen.getByLabelText("move Ring truss")).toHaveProperty("checked", true);
  fireEvent.change(input, { target: { value: "raise platform A" } });
  fireEvent.submit(input.closest("form")!);
  expect(calls).toHaveLength(2);
  expect(screen.getByRole("alert").textContent).toContain("Apply again to see its result, or discard it first");
  fireEvent.keyDown(screen.getByLabelText("Command"), { key: "Escape" });
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2].body).toEqual(calls[1].body);
  // Still being started is no result either.
  await answer({ error: "This is still being started.", details: { reason: "in_progress" } }, 409);
  // Not `disabled`, which would drop the focus: a click does nothing.
  expect(screen.getByLabelText("move Ring truss").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByLabelText("move Ring truss"));
  expect(screen.getByLabelText("move Ring truss")).toHaveProperty("checked", true);
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(4));
  expect(calls[3].body).toEqual(calls[1].body);
  await answer({ command: { id: "cmd_1" }, summary: "", takeId: "t", takeName: "Take 2" });
  expect(applied).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input.value).toBe("raise platform A");
});

it("apply: discarding a command without a known result says that it may have been carried out", async () => {
  const { calls, answer, submit } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(2));
  await answer("", 502);
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(screen.queryByLabelText("Proposed operations")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("may have been carried out");
  await submit("raise platform A");
  expect(calls).toHaveLength(3);
});

it("apply: a refusal that is not a stale preview keeps its own reason", async () => {
  const { calls, answer, submit } = controlled();
  await submit("lower the truss");
  await answer(proposal);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(calls).toHaveLength(2));
  await answer({ error: "Use CAD Apply to edit an authored CAD recipe or its geometry" }, 409);
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("Use CAD Apply");
  expect(alert.textContent).not.toContain("The scene changed");
});

it("ambiguous: choosing a candidate re-proposes with that object's id", async () => {
  const { calls, answer, submit } = controlled();
  await submit("raise the platform");
  await answer({
    revision: 3,
    discarded: 0,
    rows: [{ kind: "choice", phrase: "the platform", candidates: [{ id: "a", name: "Stepped platform A" }, { id: "b", name: "Stepped platform B" }] }],
  });
  expect(screen.getByText("“the platform” matches more than one object. Choose one:")).toBeTruthy();
  expect((screen.getByText("Apply selected").closest("button") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Stepped platform B" }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1].body).toEqual({ instruction: "raise the platform", mentions: ["b"] });
});

/** The rail with each answer held until the test releases it. */
function held() {
  const waiting: { url: string; answer: (body: unknown) => void }[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((resolve) => {
    waiting.push({ url, answer: (body) => resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })) });
  })));
  const ghosts: (ViewportExtras | undefined)[] = [], applied = vi.fn(), client = new QueryClient();
  const at = (s: Scene) => (
    <QueryClientProvider client={client}>
      <CommandRail scene={s} onGhosts={(g) => ghosts.push(g)} onApplied={applied} />
    </QueryClientProvider>
  );
  const view = render(at(scene));
  return { waiting, ghosts, applied, open: (s: Scene) => view.rerender(at(s)), input: () => screen.getByLabelText("Command") as HTMLInputElement };
}
const other: Scene = { ...scene, id: "other", title: "Another scene" };
const done = { command: { id: "cmd_1" }, summary: "moved", takeId: "t", takeName: "Take 2" };

it("keeps a command typed while the last one is being applied", async () => {
  const { waiting, applied, input } = held();
  fireEvent.change(input(), { target: { value: "lower the ring truss" } });
  fireEvent.submit(input().closest("form")!);
  await waitFor(() => expect(waiting).toHaveLength(1));
  await act(async () => waiting[0].answer(proposal));
  fireEvent.click(await screen.findByRole("button", { name: /Apply selected/ }));
  await waitFor(() => expect(waiting).toHaveLength(2));
  fireEvent.change(input(), { target: { value: "raise platform A" } });
  // Sent now, its answer would be dropped when the first command lands.
  fireEvent.submit(input().closest("form")!);
  expect(waiting).toHaveLength(2);
  await act(async () => waiting[1].answer(done));
  await waitFor(() => expect(applied).toHaveBeenCalledOnce());
  expect(input().value).toBe("raise platform A");
  fireEvent.submit(input().closest("form")!);
  await waitFor(() => expect(waiting.map((w) => w.url.split("/").pop())).toEqual(["propose", "apply", "propose"]));
});

it("never carries a proposal into another scene", async () => {
  const { waiting, open, input } = held();
  fireEvent.change(input(), { target: { value: "lower the ring truss" } });
  fireEvent.submit(input().closest("form")!);
  await waitFor(() => expect(waiting).toHaveLength(1));
  await act(async () => waiting[0].answer(proposal));
  await screen.findByRole("region", { name: "Proposed operations" });
  open(other);
  expect(screen.queryByRole("region", { name: "Proposed operations" })).toBeNull();
  expect(input().value).toBe("");
});

it("ignores answers for a scene that is no longer open", async () => {
  const { waiting, ghosts, applied, open, input } = held();
  fireEvent.change(input(), { target: { value: "lower the ring truss" } });
  fireEvent.submit(input().closest("form")!);
  await waitFor(() => expect(waiting).toHaveLength(1));
  open(other);
  const drawn = ghosts.length;
  await act(async () => waiting[0].answer(proposal));
  await act(async () => {});
  expect(ghosts).toHaveLength(drawn);
  open(scene);
  fireEvent.change(input(), { target: { value: "lower the ring truss" } });
  fireEvent.submit(input().closest("form")!);
  await waitFor(() => expect(waiting).toHaveLength(2));
  await act(async () => waiting[1].answer(proposal));
  fireEvent.click(await screen.findByRole("button", { name: /Apply selected/ }));
  await waitFor(() => expect(waiting).toHaveLength(3));
  open(other);
  await act(async () => waiting[2].answer(done));
  await act(async () => {});
  expect(applied).not.toHaveBeenCalled();
});

it("says before anyone types that commands are unavailable, and still sends what is typed (#1143)", () => {
  const message = "Editing by written command does not run here. You can still change objects directly.";
  const at = (state: string) => {
    const client = new QueryClient();
    client.setQueryData(["/api/capabilities"], { contract: "scenographist.capabilities/v1", capabilities: [{ id: "analysis.commands", state, message }] });
    render(<QueryClientProvider client={client}><CommandRail scene={scene} onGhosts={() => {}} onApplied={() => {}} /></QueryClientProvider>);
    return screen.getByLabelText("Command") as HTMLInputElement;
  };
  const input = at("disabled");
  const note = screen.getByTestId("command-rail-unavailable");
  expect(input.value).toBe("");
  expect(note.textContent).toBe(`${message} Type / for actions.`);
  expect(input.getAttribute("aria-describedby")).toBe(note.id);
  expect(input.placeholder).toBe("Commands unavailable · / action");
  // The server has the last word: the note does not lock the field.
  fireEvent.change(input, { target: { value: "lower the truss" } });
  expect((screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement).disabled).toBe(false);
  cleanup();
  expect(at("available").placeholder).toMatch(/ring truss/);
  expect(screen.queryByTestId("command-rail-unavailable")).toBeNull();
});

/** One free change: the bar says it in a line, without the list. */
const one: Proposal = { ...proposal, rows: [proposal.rows[0]] };
const applyReply = { command: { id: "cmd_1", batchRevision: 4 }, summary: "moved", takeId: "t", takeName: "Lower the truss" };

/** The simple Studio's bar, with the page's part of its state; answers wait for the test. */
function openBar(memory: { current: RailMemory | null } = { current: null }) {
  const calls: { url: string; body: { instruction: string; guard?: { operationId: string } } }[] = [];
  const waiting: ((r: Response) => void)[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Promise<Response>((resolve) => waiting.push(resolve));
  }));
  const answer = async (body: unknown, status = 200) => {
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    await act(async () => waiting.shift()!(new Response(JSON.stringify(body), { status })));
  };
  const ghosts: (ViewportExtras | undefined)[] = [], applied: Applied[] = [], outside: string[] = [];
  const client = new QueryClient();
  let tell: (outcome: RailOutcome) => void = () => {};
  let set: (next: { scene?: Scene; saving?: boolean; variant?: "bar" | "overlay" }) => void = () => {};
  function Page() {
    const [state, setState] = useState<{ scene: Scene; saving: boolean; variant: "bar" | "overlay" }>({ scene, saving: false, variant: "bar" });
    const [outcome, setOutcome] = useState<RailOutcome | null>(null), kept = useRef(memory);
    tell = setOutcome;
    set = (next) => act(() => setState((now) => ({ ...now, ...next })));
    // Another element type for each layout, as in Studio: the rail is mounted again.
    const Layout = state.variant === "bar" ? "main" : "div";
    return (
      <Layout onKeyDown={(e) => outside.push(e.key)}>
        <CommandRail key={state.variant} scene={state.scene} variant={state.variant} memory={kept.current} waiting={state.saving} outcome={outcome} onOutcome={setOutcome}
          onGhosts={(g) => ghosts.push(g)} onApplied={(a) => { applied.push(a); setOutcome({ text: "Applied." }); }} />
      </Layout>
    );
  }
  const view = render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
  const input = () => screen.getByLabelText("Command") as HTMLInputElement;
  const ask = async (text: string, reply: Proposal) => {
    fireEvent.change(input(), { target: { value: text } });
    fireEvent.submit(input().closest("form")!);
    await answer(reply);
  };
  const said = () => screen.getByTestId("ask-status").textContent;
  const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
  return { ...view, client, calls, answer, ghosts, applied, outside, input, ask, button, set: (next: Parameters<typeof set>[0]) => set(next), said, say: (text: string) => act(() => tell({ text })) };
}
const drawn = (ghosts: (ViewportExtras | undefined)[]) => {
  const world = new THREE.Scene();
  ghosts.at(-1)?.({ world } as never);
  return world.children.length;
};

it("bar: one free change is one line with Reject and Apply, and says how it ended", async () => {
  const { ask, button, said, ghosts, calls, answer, applied, input } = openBar();
  expect(screen.getByRole("region", { name: "Ask for a change" })).toBeTruthy();
  expect(said()).toBe("");
  await ask("lower the truss", one);
  expect(screen.queryByRole("region", { name: "Proposed operations" })).toBeNull();
  expect(said()).toBe("Preview. Nothing has changed yet. Ring truss: height 9.0 m → 7.5 m");
  expect(drawn(ghosts)).toBe(1);
  button("Reject").focus();
  fireEvent.click(button("Reject"));
  expect(said()).toBe("Rejected. Nothing changed.");
  expect(document.activeElement).toBe(screen.getByTestId("ask-status"));
  expect(ghosts.at(-1)).toBeUndefined();
  expect(calls).toHaveLength(1);

  await ask("lower the truss", one);
  button(/^Apply/).focus();
  fireEvent.click(button(/^Apply/));
  await answer(applyReply);
  expect(applied).toEqual([applyReply]);
  expect(said()).toBe("Applied.");
  expect(document.activeElement).toBe(screen.getByTestId("ask-status"));
  expect(input().value).toBe("");
});

it("bar: a paid change keeps its list and its cost beside Apply", async () => {
  const { ask, button, said } = openBar();
  await ask("regenerate platform A", { ...proposal, rows: [proposal.rows[1]] });
  const card = screen.getByRole("region", { name: "Proposed operations" });
  expect(within(card).getByText("30 credits")).toBeTruthy();
  expect(within(card).getByText("Estimate · 30 credits")).toBeTruthy();
  expect(button(/^Apply selected · 1/).disabled).toBe(false);
  expect(said()).toBe("Preview. Nothing has changed yet.");
});

it("bar: when the scene moves on the preview is stale, its outlines go, and only Ask again asks", async () => {
  const { ask, button, said, ghosts, calls, set } = openBar();
  await ask("lower the truss", one);
  // A hand edit on its way: what the preview was checked against is about to change.
  set({ saving: true });
  expect(button(/^Apply/).disabled).toBe(true);
  expect(said()).toBe("Preview. Nothing has changed yet. Apply is off until your last edit is saved. Ring truss: height 9.0 m → 7.5 m");
  set({ saving: false, scene: { ...scene, revision: 4 } });
  expect(said()).toBe("The scene changed since this preview. Nothing was applied.");
  expect(ghosts.at(-1)).toBeUndefined();
  expect(button(/^Apply/).disabled).toBe(true);
  fireEvent.keyDown(screen.getByLabelText("Command"), { key: "Enter", ctrlKey: true });
  expect(calls).toHaveLength(1);
  fireEvent.click(button("Ask again"));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]).toEqual(calls[0]);
});

it("bar: a stale preview lists the edits since, newest first, and offers Ask again and Reject", async () => {
  const time = "2026-12-27T10:00:00Z", id = "ring-truss", rail = openBar();
  const entry = (revision: number, ops: object[]) => ({ revision, ops, time, userId: "u", source: "drawn", provenance: {} });
  await rail.ask("lower the truss", one);
  expect(screen.queryByTestId("what-changed")).toBeNull();
  const known = scene.objects.find((o) => o.name === "Ring truss")!;
  rail.client.setQueryData([`/api/scenes/${scene.id}/ops?since=3`], [
    entry(3, [{ type: "remove", id }]),
    entry(4, [{ type: "rotate", id: known.id, rotation: { x: 0, y: 90, z: 0 } }, { type: "set locked", id: known.id, locked: false }]),
    // Gone from the scene, and still named.
    entry(5, [{ type: "remove", id: known.id }]),
  ]);
  rail.set({ scene: { ...scene, revision: 5, objects: scene.objects.filter((o) => o !== known) } });
  const list = within(screen.getByRole("region", { name: "What changed since revision 3 · 2 edits" }));
  expect(list.getAllByRole("listitem").map((li) => li.textContent!.replace(/, .*? · /, " · "))).toEqual(["Revision 5 · Remove Ring truss", "Revision 4 · Rotate Ring truss to 90°; Unlock Ring truss"]);
  expect(list.queryByText(/not in the list/)).toBeNull();
  expect(rail.button("Ask again")).toBeTruthy();
  expect(rail.button(/^Apply/).disabled).toBe(true);
  fireEvent.click(rail.button("Reject"));
  expect(rail.said()).toBe("Rejected. Nothing was applied.");
  expect(screen.queryByTestId("what-changed")).toBeNull();
  // Only the request itself was ever sent.
  expect(rail.calls).toHaveLength(1);
});

it("bar: what changed names an object that came and went after the preview", async () => {
  const time = "2026-12-27T10:00:00Z", rail = openBar(), lamp = { ...scene.objects[0], id: "9f1c-uuid", name: "Lamp" };
  const entry = (revision: number, ops: object[]) => ({ revision, ops, time, userId: "u", source: "drawn", provenance: {} });
  await rail.ask("lower the truss", one);
  rail.client.setQueryData([`/api/scenes/${scene.id}/ops?since=3`], [
    entry(4, [{ type: "add", object: lamp }]), entry(5, [{ type: "set visible", id: lamp.id, visible: false }]), entry(6, [{ type: "remove", id: lamp.id }]),
  ]);
  rail.set({ scene: { ...scene, revision: 6 } });
  const list = screen.getByTestId("what-changed").textContent;
  expect(list).toContain("Remove Lamp");
  expect(list).toContain("Hide Lamp");
  expect(list).not.toContain(lamp.id);
});

it("bar: a preview the server calls stale is stale here too", async () => {
  const { ask, button, said, answer } = openBar();
  await ask("lower the truss", one);
  fireEvent.click(button(/^Apply/));
  await answer({ error: "The scene changed since this preview.", details: { revision: 4 } }, 409);
  expect(said()).toBe("The scene changed since this preview. Nothing was applied.");
  expect(button("Ask again")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("bar: its own change arriving before the reply is not called stale", async () => {
  const { ask, button, said, set, answer, applied } = openBar();
  await ask("lower the truss", one);
  fireEvent.click(button(/^Apply/));
  await waitFor(() => expect(said()).toBe("Applying…"));
  set({ scene: { ...scene, revision: 4 } });
  expect(said()).toBe("Applying…");
  await answer(applyReply);
  expect(applied).toHaveLength(1);
  expect(said()).toBe("Applied.");
});

it("bar: an Apply with no answer never says that nothing was applied, and repeats the same operation", async () => {
  const { ask, button, said, set, answer, calls, applied } = openBar();
  await ask("lower the truss", one);
  fireEvent.click(button(/^Apply/));
  await answer({ error: "Bad gateway" }, 502);
  // It had landed: the scene moves on all the same.
  set({ scene: { ...scene, revision: 4 } });
  expect(said()).toContain("this may already be applied");
  // Also after a visit to another layout.
  set({ variant: "overlay" });
  set({ variant: "bar" });
  expect(said()).toContain("this may already be applied");
  fireEvent.click(button(/^Apply/));
  await answer(applyReply);
  expect(calls[2].body.guard!.operationId).toBe(calls[1].body.guard!.operationId);
  expect(applied).toHaveLength(1);
});

it("bar: typed text and the proposal come back in the next layout, only for the same scene, and outlines never outlive the rail", async () => {
  const memory = { current: null as RailMemory | null };
  const { ask, ghosts, input, set, said, unmount } = openBar(memory);
  await ask("lower the truss", one);
  fireEvent.change(input(), { target: { value: "then raise A" } });
  set({ variant: "overlay" });
  expect(input().value).toBe("then raise A");
  expect(screen.getByRole("region", { name: "Proposed operations" })).toBeTruthy();
  set({ variant: "bar" });
  expect(said()).toContain("Ring truss: height 9.0 m → 7.5 m");
  expect(drawn(ghosts)).toBe(1);
  unmount();
  expect(ghosts.at(-1)).toBeUndefined();
  const again = openBar(memory);
  expect(again.input().value).toBe("then raise A");
  again.set({ scene: { ...scene, id: "other" } });
  expect(again.input().value).toBe("");
  expect(again.said()).toBe("");
});

it("bar: Escape closes the picker, then stops the request, then rejects the card, and only then is the Studio's", async () => {
  const { ask, answer, input, said, outside } = openBar();
  fireEvent.change(input(), { target: { value: "raise @step" } });
  // Guided's object list is already called "Scene objects".
  expect(screen.getByRole("listbox", { name: "Objects to mention" })).toBeTruthy();
  const escape = () => fireEvent.keyDown(input(), { key: "Escape" });
  escape();
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.submit(input().closest("form")!);
  await waitFor(() => expect(said()).toBe("Working on “raise @step”. You can keep editing."));
  escape();
  await waitFor(() => expect(said()).toBe("Stopped. Your text is kept."));
  await answer(one);
  expect(said()).toBe("Stopped. Your text is kept.");
  await ask("lower the truss", one);
  escape();
  expect(said()).toBe("Rejected. Nothing changed.");
  expect(outside).toEqual([]);
  escape();
  expect(outside).toEqual(["Escape"]);
});

it("bar: after a lost answer the selection stays, so that Apply again can find out", async () => {
  const two: Proposal = { ...proposal, rows: [proposal.rows[0], proposal.rows[1]] };
  const { ask, button, said, answer, calls, applied, set } = openBar();
  await ask("lower the truss", two);
  fireEvent.click(button(/^Apply/));
  await answer({ error: "Bad gateway" }, 502);
  const paid = () => screen.getByLabelText("regenerate Stepped platform A") as HTMLInputElement;
  fireEvent.click(paid());
  expect(paid().checked).toBe(true);
  set({ variant: "overlay" });
  fireEvent.click(paid());
  expect(paid().checked).toBe(true);
  expect(screen.getByTestId("apply-state").textContent).toContain("this may already be applied");
  expect(screen.queryByTestId("ghost-legend")).toBeNull();
  set({ variant: "bar" });
  expect(said()).toContain("this may already be applied");
  fireEvent.click(button(/^Apply/));
  await answer(applyReply);
  expect(calls[2].body).toEqual(calls[1].body);
  expect(applied).toHaveLength(1);
});

it("an answer to Apply that comes after a change of layout still ends it, in the layout shown then", async () => {
  const { ask, button, said, answer, applied, input, set } = openBar();
  await ask("lower the truss", one);
  fireEvent.click(button(/^Apply/));
  set({ variant: "overlay" });
  expect(screen.getByTestId("apply-state").textContent).toBe("Applying…");
  expect(button(/^Apply/).disabled).toBe(true);
  await answer(applyReply);
  expect(applied).toEqual([applyReply]);
  expect(screen.queryByRole("region", { name: "Proposed operations" })).toBeNull();
  expect(input().value).toBe("");
  set({ variant: "bar" });
  expect(said()).toBe("Applied.");
});

it("an answer to Apply that comes while no rail is shown is there when one is", async () => {
  const memory = { current: null as RailMemory | null };
  const first = openBar(memory);
  await first.ask("lower the truss", one);
  fireEvent.click(first.button(/^Apply/));
  await waitFor(() => expect(first.calls).toHaveLength(2));
  first.unmount();
  // A real refusal: nothing was applied, and it is not called unanswered.
  await first.answer({ error: "Ring truss is locked" }, 422);
  const back = openBar(memory);
  expect(screen.getByRole("alert").textContent).toContain("Ring truss is locked");
  expect(back.said()).toBe("Preview. Nothing has changed yet. Ring truss: height 9.0 m → 7.5 m");
  expect(back.button(/^Apply/).disabled).toBe(false);
  fireEvent.click(back.button(/^Apply/));
  await waitFor(() => expect(back.calls).toHaveLength(1));
  back.unmount();
  await back.answer({ error: "The scene changed since this preview.", details: { revision: 4 } }, 409);
  openBar(memory).set({ variant: "overlay" });
  expect(screen.getByRole("alert").textContent).toContain("The scene changed since this preview. Nothing was applied");
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it("bar: how an Undo ended is said beside an open preview", async () => {
  const { ask, said, say } = openBar();
  await ask("lower the truss", one);
  say("Undo failed: SYNTHETIC-REASON");
  expect(said()).toBe("Undo failed: SYNTHETIC-REASON Preview. Nothing has changed yet. Ring truss: height 9.0 m → 7.5 m");
});

it("bar: Show original hides the outlines and sends nothing, and a new preview is drawn again", async () => {
  const { ask, button, ghosts, calls } = openBar();
  await ask("lower the truss", one);
  fireEvent.click(button("Show original"));
  expect(ghosts.at(-1)).toBeUndefined();
  fireEvent.click(button("Show the change"));
  expect(drawn(ghosts)).toBe(1);
  fireEvent.click(button("Show original"));
  expect(calls).toHaveLength(1);
  await ask("lower the truss", one);
  expect(drawn(ghosts)).toBe(1);
  fireEvent.click(button("Reject"));
  expect(screen.queryByRole("button", { name: /^Show (original|the change)$/ })).toBeNull();
});

it("bar: choosing one of several objects keeps the focus in the bar", async () => {
  const { ask, button, answer } = openBar();
  await ask("raise the platform", { ...proposal, rows: [{ kind: "choice", phrase: "the platform", candidates: [{ id: "a", name: "Stepped platform A" }] }] });
  button("Stepped platform A").focus();
  fireEvent.click(button("Stepped platform A"));
  await answer(one);
  expect(document.activeElement).toBe(screen.getByTestId("ask-status"));
});

it("bar: a part that did not start stays in the card, also when the answer comes to another layout", async () => {
  for (const variant of ["bar", "overlay"] as const) {
    const { ask, button, answer, calls, applied, set, said } = openBar();
    await ask("lower the truss", { ...proposal, rows: [proposal.rows[0], proposal.rows[1]] });
    fireEvent.click(button(/^Apply/));
    set({ variant });
    await answer({ ...applyReply, restRevision: 5, notStarted: [{ index: 1, objectId: "a", objectName: "Stepped platform A", reason: "Not enough credits." }] });
    expect(applied).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain("Started: Ring truss. Not started: Stepped platform A (Not enough credits).");
    expect(screen.queryByLabelText("move Ring truss")).toBeNull();
    set({ variant: "bar", scene: { ...scene, revision: 5 } });
    expect(said()).toContain("This part did not start.");
    fireEvent.click(button(/^Apply/));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].body.guard).toMatchObject({ baseRevision: 5 });
    expect(calls[2].body.guard!.operationId).not.toBe(calls[1].body.guard!.operationId);
    cleanup();
  }
});

it("bar: a changed price that is answered to another layout stands in the card there", async () => {
  const { ask, button, answer, calls, set } = openBar();
  await ask("regenerate platform A", { ...proposal, rows: [proposal.rows[1]] });
  fireEvent.click(button(/^Apply/));
  set({ variant: "overlay" });
  await answer({ error: "The price or its provider changed.", details: { reason: "price_changed", credits: 40, prices: [{ credits: 40, provider: "tripo" }] } }, 409);
  expect(screen.getByText("40 credits · tripo")).toBeTruthy();
  fireEvent.click(button(/^Apply/));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2].body).toMatchObject({ prices: [{ credits: 40, provider: "tripo" }] });
});

it("bar: without a known result nothing else can be asked, and too few credits is a result", async () => {
  const { ask, button, answer, calls, input, said } = openBar();
  await ask("regenerate platform A", { ...proposal, rows: [proposal.rows[1]] });
  fireEvent.click(button(/^Apply/));
  await answer({ error: "It could not be checked whether this started.", details: { reason: "unconfirmed" } }, 503);
  fireEvent.change(input(), { target: { value: "raise platform A" } });
  fireEvent.submit(input().closest("form")!);
  expect(calls).toHaveLength(2);
  expect(screen.getByRole("alert").textContent).toContain("or close it first");
  fireEvent.click(button(/^Apply/));
  await answer({ error: "There are not enough credits for this.", details: { reason: "insufficient" } }, 402);
  expect(said()).toBe("Preview. Nothing has changed yet.");
  fireEvent.submit(input().closest("form")!);
  await waitFor(() => expect(calls).toHaveLength(4));
});

it("bar: without a connection it sends nothing, says why, and keeps the text and the proposal", async () => {
  const { ask, said, input, button, calls } = openBar();
  const line = (type: "offline" | "online") => act(() => { window.dispatchEvent(new Event(type)); });
  line("offline");
  // At rest it is still one row.
  expect(said()).toBe("");
  line("online");
  await ask("lower the truss", one);
  line("offline");
  expect(said()).toContain("No connection.");
  expect([button(/^Apply/).disabled, button("Ask").disabled]).toEqual([true, true]);
  fireEvent.submit(input().closest("form")!);
  fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
  expect(calls).toHaveLength(1);
  expect(input().value).toBe("lower the truss");
  // An action from the palette needs no server.
  fireEvent.change(input(), { target: { value: "/x" } });
  expect(button("Ask").disabled).toBe(false);
  fireEvent.change(input(), { target: { value: "lower the truss" } });
  line("online");
  expect([button(/^Apply/).disabled, button("Ask").disabled]).toEqual([false, false]);
  expect(said()).toBe("Preview. Nothing has changed yet. Ring truss: height 9.0 m → 7.5 m");
});

it("bar: says outside itself why a request or an Apply failed, until the next one", async () => {
  const reasons: (string | null)[] = [], replies = [[503, { message: "Busy." }], [200, one], [422, { message: "The wall is locked." }], [409, { message: "Changed.", revision: 4 }]] as [number, unknown][];
  vi.stubGlobal("fetch", vi.fn(async () => { const [status, body] = replies.shift()!; return new Response(JSON.stringify(body), { status }); }));
  render(<QueryClientProvider client={new QueryClient()}><CommandRail scene={scene} variant="bar" onGhosts={() => {}} onApplied={() => {}} onFailed={(reason) => reasons.push(reason)} /></QueryClientProvider>);
  const input = screen.getByLabelText("Command");
  fireEvent.change(input, { target: { value: "lower the truss" } });
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(reasons).toEqual([null, "Busy."]));
  fireEvent.submit(input.closest("form")!);
  fireEvent.click(await screen.findByRole("button", { name: /^Apply/ }));
  await waitFor(() => expect(reasons).toEqual([null, "Busy.", null, "The wall is locked."]));
  fireEvent.click(screen.getByRole("button", { name: /^Apply/ }));
  await waitFor(() => expect(reasons.slice(4)).toEqual([null, "The scene changed since this preview. Nothing was applied."]));
});

/** What the server's rules answer (worker/services/ruleProposal.ts). */
const unread: Proposal = { revision: 3, discarded: 0, rows: [], message: "I can't read that yet.", examples: ["make Ring truss 20 cm wider", "move Stepped platform A 50 cm stage left"] };
const which = (phrase: string, ...ids: string[]): Proposal => ({ revision: 3, discarded: 0, rows: [{ kind: "choice", phrase, candidates: ids.map((id) => ({ id, name: id[0] === "c" ? "Column" : "Wall" })) }] });
const pairs: Scene = { ...scene, objects: [[-2, "c1", "Column"], [2, "c2", "Column"], [-3, "w1", "Wall"], [3, "w2", "Wall"]].map(([x, id, name]) => ({ ...object(id as string, name as string), position: { x: x as number, y: 0.5, z: 0 } })) };

/** Either layout with a selection, answered in order. */
function answered(variant: "bar" | "overlay", at: Scene, selected: string[], replies: (Proposal | number)[]) {
  const sent: { instruction?: string; mentions?: string[]; selection?: string[] }[] = [], waiting = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    const reply = replies.shift()!;
    return typeof reply === "number" ? new Response(JSON.stringify({ error: "Busy." }), { status: reply }) : new Response(JSON.stringify(reply));
  }));
  render(<QueryClientProvider client={new QueryClient()}><CommandRail scene={at} variant={variant} selected={selected} onGhosts={() => {}} onApplied={() => {}} onProposal={waiting} /></QueryClientProvider>);
  const input = screen.getByLabelText("Command") as HTMLInputElement;
  const ask = (text: string) => { fireEvent.change(input, { target: { value: text } }); fireEvent.submit(input.closest("form")!); };
  return { sent, input, ask, waiting };
}

it.each(["bar", "overlay"] as const)("%s: an unread request keeps its text and gives the reason and examples, and an example only fills the field", async (variant) => {
  const { sent, input, ask, waiting } = answered(variant, scene, ["truss"], [unread]);
  ask("make it feel warmer");
  const examples = within(await screen.findByRole("group", { name: "Examples" })).getAllByRole("button");
  expect(sent).toEqual([{ instruction: "make it feel warmer", mentions: [], selection: ["truss"] }]);
  expect(screen.getByText("I can't read that yet. Nothing has changed.")).toBeTruthy();
  expect(input.value).toBe("make it feel warmer");
  expect(waiting).toHaveBeenLastCalledWith("answer");
  // Nothing to apply, and no price.
  expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
  expect(document.body.textContent).not.toMatch(/credit|free|No operations proposed/);
  expect(examples.map((b) => b.textContent)).toEqual(unread.examples);
  fireEvent.click(examples[1]);
  expect(input.value).toBe("move Stepped platform A 50 cm stage left");
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole("group", { name: "Examples" })).toBeNull();
  expect(waiting).toHaveBeenLastCalledWith(false);
  expect(sent).toHaveLength(1);
});

it.each(["bar", "overlay"] as const)("%s: two unclear names are settled one after the other, for the request that was asked", async (variant) => {
  const settled: Proposal = { ...proposal, rows: [{ ...proposal.rows[0], objectId: "c2", objectName: "Column" } as Proposal["rows"][number]] };
  const { sent, input, ask, waiting } = answered(variant, pairs, [], [which("column", "c1", "c2"), which("apart", "c2", "w1", "w2"), 503, settled]);
  ask("put the column 2 m upstage of the wall");
  // One name on two buttons: where they stand tells them apart.
  fireEvent.click(await screen.findByRole("button", { name: "Column · x 2.0 m" }));
  expect(waiting).toHaveBeenLastCalledWith("answer");
  // Typed on meanwhile: the answers still belong to the first request.
  fireEvent.change(input, { target: { value: "then turn it" } });
  const wall = await screen.findByRole("button", { name: "Wall · x -3.0 m" });
  // Chosen already, so it is not offered again.
  expect(screen.queryByRole("button", { name: /^Column/ })).toBeNull();
  fireEvent.click(wall);
  const alert = await screen.findByRole("alert");
  fireEvent.click(within(alert).getByRole("button", { name: variant === "bar" ? "Ask again" : "Retry" }));
  await screen.findByRole("button", { name: /^Apply/ });
  const instruction = "put the column 2 m upstage of the wall";
  expect(sent).toEqual([{ instruction, mentions: [] }, { instruction, mentions: ["c2"] }, { instruction, mentions: ["c2", "w1"] }, { instruction, mentions: ["c2", "w1"] }]);
  expect(input.value).toBe("then turn it");
  expect(waiting).toHaveBeenLastCalledWith(true);
  expect(document.body.textContent).not.toMatch(/credits/);
});

it("an answer about an earlier request goes when the next one fails, and the text stays", async () => {
  const { input, ask } = answered("bar", scene, [], [unread, 503]);
  ask("make it feel warmer");
  await screen.findByRole("group", { name: "Examples" });
  ask("widen the truss");
  expect((await screen.findByRole("alert")).textContent).toContain("Busy. · Nothing changed. Your text is kept.");
  expect(screen.queryByText(/I can't read that yet/)).toBeNull();
  expect(input.value).toBe("widen the truss");
});

const question = (message: string): Proposal => ({ revision: 3, discarded: 0, rows: [], message });

it.each(["bar", "overlay"] as const)("%s: the answers to \"which one?\" stay for the sentence corrected as the server asks", async (variant) => {
  const { sent, ask } = answered(variant, pairs, [], [which("the column", "c1", "c2"), which("the wall", "w1", "w2"), question("Which unit?"), question("Between centres?"), 503, one]);
  ask("put the column 2 upstage of the wall");
  fireEvent.click(await screen.findByRole("button", { name: "Column · x 2.0 m" }));
  fireEvent.click(await screen.findByRole("button", { name: "Wall · x -3.0 m" }));
  await screen.findByText("Which unit? Nothing has changed.");
  ask("put the column 2 m upstage of the wall");
  await screen.findByText("Between centres? Nothing has changed.");
  ask("put the column 2 m upstage of the wall, centre to centre");
  // A failure in between does not lose them either.
  await screen.findByRole("alert");
  ask("put the column 3 m upstage of the wall, centre to centre");
  await screen.findByRole("button", { name: /^Apply/ });
  expect(sent.map((s) => s.mentions)).toEqual([[], ["c2"], ["c2", "w1"], ["c2", "w1"], ["c2", "w1"], ["c2", "w1"]]);
  // That request is settled: the next one starts afresh.
  ask("widen the column by 20 cm");
  await waitFor(() => expect(sent.at(-1)).toEqual({ instruction: "widen the column by 20 cm", mentions: [] }));
});

it("an answer goes with its name, a newer @ pick or another selection, and one for \"it\" stays", async () => {
  const unit = question("Which unit?");
  const { sent, input, ask } = answered("bar", pairs, ["c1", "w1"], [which("it", "c1", "w1"), unit, unit, unit, unit, unit]);
  const asks = async (text: string, mentions: string[]) => {
    const before = sent.length;
    ask(text);
    await waitFor(() => expect(sent).toHaveLength(before + 1));
    expect(sent.at(-1)).toEqual({ instruction: text, mentions, selection: ["c1", "w1"] });
  };
  await asks("widen it by 20", []);
  fireEvent.click(await screen.findByRole("button", { name: "Column" }));
  await screen.findByText(/^Which unit/);
  await asks("widen it by 20 cm", ["c1"]);
  await screen.findByText(/^Which unit/);
  await asks("widen the column by 20", ["c1"]);
  await screen.findByText(/^Which unit/);
  fireEvent.change(input, { target: { value: "widen @col" } });
  fireEvent.click(screen.getByRole("option", { name: /Column · x 2\.0 m/ }));
  await asks("widen @Column by 20", ["c2"]);
  await screen.findByText(/^Which unit/);
  await asks("widen the wall by 20", []);
});

it("an answer does not outlive another selection", async () => {
  const sent: { mentions: string[] }[] = [], replies = [which("the column", "c1", "c2"), question("Which unit?"), question("Which unit?")];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response(JSON.stringify(replies.shift())); }));
  const client = new QueryClient();
  const at = (selected: string[]) => <QueryClientProvider client={client}><CommandRail scene={pairs} variant="bar" selected={selected} onGhosts={() => {}} onApplied={() => {}} /></QueryClientProvider>;
  const view = render(at([])), input = screen.getByLabelText("Command");
  const ask = (text: string) => { fireEvent.change(input, { target: { value: text } }); fireEvent.submit(input.closest("form")!); };
  ask("widen the column by 20");
  fireEvent.click(await screen.findByRole("button", { name: "Column · x 2.0 m" }));
  await screen.findByText(/^Which unit/);
  view.rerender(at(["c1"]));
  ask("widen the column by 20 cm");
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent.at(-1)).toMatchObject({ mentions: [], selection: ["c1"] });
});

it.each(["bar", "overlay"] as const)("%s: stopping a request does not bring back the answer to the one before", async (variant) => {
  const { answer, ask, button, input, set, said } = openBar();
  set({ variant });
  await ask("make it feel warmer", unread);
  await screen.findByRole("group", { name: "Examples" });
  fireEvent.change(input(), { target: { value: "widen the truss by 20 cm" } });
  fireEvent.submit(input().closest("form")!);
  await screen.findByText(/^(Working on|Reading) /);
  if (variant === "bar") fireEvent.click(button("Stop"));
  else fireEvent.keyDown(input(), { key: "Escape" });
  await waitFor(() => expect(screen.queryByText(/^(Working on|Reading) /)).toBeNull());
  expect(screen.queryByText(/I can't read that yet/)).toBeNull();
  expect(screen.queryByRole("group", { name: "Examples" })).toBeNull();
  if (variant === "bar") expect(said()).toBe("Stopped. Your text is kept.");
  expect(input().value).toBe("widen the truss by 20 cm");
  // Its late answer changes nothing.
  await answer(one);
  expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
});

it("a different object picked with @ replaces the one of the same name", async () => {
  const { sent, input, ask } = answered("overlay", pairs, [], [which("column", "c1", "c2")]);
  fireEvent.change(input, { target: { value: "widen @col" } });
  fireEvent.click(screen.getByRole("option", { name: /Column · x -2\.0 m/ }));
  fireEvent.change(input, { target: { value: "widen @col" } });
  fireEvent.click(screen.getByRole("option", { name: /Column · x 2\.0 m/ }));
  ask("widen @Column by 20 cm");
  await waitFor(() => expect(sent).toEqual([{ instruction: "widen @Column by 20 cm", mentions: ["c2"] }]));
});

it("Apply keeps what was typed since the request it applies", async () => {
  const { ask, button, answer, input } = openBar();
  await ask("lower the truss", one);
  fireEvent.change(input(), { target: { value: "then raise A" } });
  fireEvent.click(button(/^Apply/));
  await answer(applyReply);
  expect(input().value).toBe("then raise A");
});

it.each(["bar", "overlay"] as const)("%s: says what it can read once the server says that it reads", (variant) => {
  const client = new QueryClient();
  client.setQueryData(["/api/capabilities"], { contract: "scenographist.capabilities/v1", capabilities: [{ id: "analysis.commands", state: "available", message: "ok" }] });
  render(<QueryClientProvider client={client}><CommandRail scene={scene} variant={variant} onGhosts={() => {}} onApplied={() => {}} /></QueryClientProvider>);
  const input = screen.getByLabelText("Command") as HTMLInputElement, note = screen.getByTestId("command-rail-reads");
  expect(note.textContent).toBe("Simple changes can be read here: the width, depth, position, turn or material of one object you name or select. Type / for actions.");
  expect(input.getAttribute("aria-describedby")).toContain(note.id);
  expect(input.placeholder).not.toContain("unavailable");
  expect(note.className).toBe("sr-only");
  fireEvent.focus(input);
  expect(note.className).not.toBe("sr-only");
});

/* ------------------------------------------------------- in a session */

const waits = (id = "p1") => ({ answer: { text: "Ring truss" }, waiting: { proposal: { id, words: "lower the truss", mentions: [], selection: [] }, check: { revision: 3, message: null, rows: one.rows } } });
const noChange = { answer: { text: "I can't read that yet.\n\"make Ring truss 20 cm wider\"", event: null, refs: [] }, waiting: null };
/** The rail as the page shows it for one session, with every request answered by the test. `read.now`: the proposal that the session has waiting. */
function openSession(id = "s1", client = new QueryClient()) {
  const calls: { path: string; body: any }[] = [], waiting: ((r: Response | Error) => void)[] = [], read: { now?: string | null; check?: () => object } = {};
  vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => {
    const path = url.replace(/^\/api\/sessions\/?/, "");
    // Reading and saving the text is tested with the desk (session-desk.test.ts).
    if (path === id && read.now !== undefined) return Promise.resolve(Response.json({ session: {}, proposal: read.now && { id: read.now } }));
    if (path.endsWith("/recheck") && read.check) return Promise.resolve(Response.json(read.check()));
    if (init.method !== "POST" || path.endsWith("/recheck")) return Promise.resolve(Response.json({ error: "x" }, { status: 503 }));
    calls.push({ path, body: JSON.parse(String(init.body)) });
    return new Promise<Response>((resolve, fail) => waiting.push((r) => (r instanceof Error ? fail(r) : resolve(r))));
  }));
  const answer = async (body: unknown, status = 200) => {
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    await act(async () => { waiting.shift()!(body instanceof Error ? body : new Response(JSON.stringify(body), { status })); });
  };
  const ghosts: (ViewportExtras | undefined)[] = [], applied: Applied[] = [];
  let go: (next: { id?: string; variant?: "bar" | "overlay"; scene?: Scene }) => void = () => {};
  function Page() {
    const [state, setState] = useState<{ id: string; variant: "bar" | "overlay"; scene: Scene }>({ id, variant: "bar", scene });
    const desk = sessionDesk(client, "u1", state.scene, state.id), { outcome } = useSyncExternalStore(desk.subscribe, desk.get);
    go = (next) => act(() => setState((now) => ({ ...now, ...next })));
    return <CommandRail key={state.variant} scene={state.scene} variant={state.variant} memory={desk.memory} session={desk} outcome={outcome} onOutcome={desk.tell} onGhosts={(g) => ghosts.push(g)} onApplied={(a) => applied.push(a)} />;
  }
  const view = render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
  const input = () => screen.getByLabelText("Command") as HTMLInputElement;
  const ask = (text: string) => { fireEvent.change(input(), { target: { value: text } }); fireEvent.submit(input().closest("form")!); };
  return { ...view, calls, read, answer, ghosts, applied, input, ask, client, go: (next: Parameters<typeof go>[0]) => go(next), said: () => screen.getByTestId("ask-status").textContent, button: (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement };
}

it("session: asks, applies as a whole under the proposal's id, and says Rejected only when the server has it", async () => {
  const { ask, answer, said, calls, button, applied, input } = openSession();
  ask("lower the truss");
  await answer(waits());
  expect(said()).toBe("Preview. Nothing has changed yet. Ring truss: height 9.0 m → 7.5 m");
  fireEvent.click(button("Reject"));
  await answer(new TypeError("Failed to fetch"));
  expect(screen.getByRole("alert").textContent).toContain("It still waits.");
  expect(said()).toContain("Preview.");
  fireEvent.click(button("Reject"));
  await answer({ session: {} });
  expect(said()).toBe("Rejected. Nothing changed.");
  ask("lower the truss");
  await answer(waits("p2"));
  fireEvent.click(button(/^Apply/));
  await answer({ error: "Bad gateway" }, 502);
  expect(said()).toContain("this may already be applied");
  fireEvent.click(button(/^Apply/));
  await answer({ applied: applyReply });
  expect(calls.slice(-2).map((c) => c.body)).toEqual([{ proposalId: "p2", revision: 3 }, { proposalId: "p2", revision: 3 }]);
  expect([applied, input().value]).toEqual([[applyReply], ""]);
});

it("session: the same words after a lost answer go out under the same id, and other words under a new one", async () => {
  const { ask, answer, calls, button } = openSession();
  ask("lower the truss");
  await answer(new TypeError("Failed to fetch"));
  fireEvent.click(button("Ask again"));
  await answer(new TypeError("Failed to fetch"));
  ask("lower the truss");
  await answer(waits());
  ask("raise it");
  await answer(noChange);
  const ids = calls.map((c) => c.body.operationId);
  expect([ids[1], ids[2], ids[3] === ids[0]]).toEqual([ids[0], ids[0], false]);
});

it("session: an answer without a proposal lies over the one that waits, and Close shows it again", async () => {
  const { ask, answer, said, button, ghosts, input, calls } = openSession();
  ask("lower the truss");
  await answer(waits());
  ask("what does the last row see?");
  await answer(noChange);
  expect(said()).toBe("I can't read that yet. Nothing has changed. The change proposed before still waits: Close shows it.");
  expect(drawn(ghosts)).toBe(0);
  fireEvent.click(button("Close"));
  expect(said()).toContain("Preview. Nothing has changed yet.");
  expect(drawn(ghosts)).toBe(1);
  expect([input().value, calls.length]).toEqual(["what does the last row see?", 2]);
});

it("session: an answer that comes while another session is shown is kept in its own", async () => {
  const { ask, answer, said, input, go, button, applied } = openSession();
  ask("lower the truss");
  go({ id: "s2" });
  expect([input().value, said()]).toEqual(["", ""]);
  fireEvent.change(input(), { target: { value: "turn the platform" } });
  await answer(waits());
  expect([input().value, said()]).toEqual(["turn the platform", ""]);
  go({ id: "s1" });
  expect(input().value).toBe("lower the truss");
  expect(said()).toContain("Preview. Nothing has changed yet.");
  // The same for Apply, and through the other layout.
  fireEvent.click(button(/^Apply/));
  go({ id: "s2" });
  await answer({ applied: applyReply });
  expect([input().value, applied.length]).toEqual(["turn the platform", 1]);
  go({ id: "s1", variant: "overlay" });
  expect([input().value, screen.queryByRole("region", { name: "Proposed operations" })]).toEqual(["", null]);
});

it("session: a request that was still on its way when the layout changed is shown as such, and answered there", async () => {
  const { ask, answer, go, said } = openSession();
  ask("lower the truss");
  go({ variant: "overlay" });
  expect(screen.getByText(/Reading “lower the truss”/)).toBeTruthy();
  go({ variant: "bar" });
  expect(said()).toContain("Working on “lower the truss”");
  await answer(waits());
  expect(said()).toContain("Preview.");
});

it("session: a request that is too long is not sent, and stays", async () => {
  const { ask, calls, input } = openSession();
  ask("x".repeat(2001));
  expect(screen.getByRole("alert").textContent).toContain("can have 2,000 characters, and this one has 2,001");
  expect([calls.length, input().value.length]).toEqual([0, 2001]);
});

it("session: after an Apply without an answer, the next answer says of that change only what the session knows", async () => {
  for (const known of ["applied", "waits", "nobody"]) {
    const { ask, answer, said, button, read, unmount } = openSession();
    ask("lower the truss");
    await answer(waits());
    fireEvent.click(button(/^Apply/));
    await answer(new TypeError("Failed to fetch"));
    if (known !== "nobody") read.now = known === "applied" ? null : "p1";
    ask("what does the last row see?");
    await answer(noChange);
    if (known === "applied") {
      await waitFor(() => expect(said()).toBe("The change that waited here was decided. The conversation says how. I can't read that yet."));
      fireEvent.click(button("Close"));
      expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
    } else if (known === "waits") {
      await waitFor(() => expect(said()).toBe("I can't read that yet. Nothing has changed. The change proposed before still waits: Close shows it."));
      fireEvent.click(button("Close"));
      expect(said()).toContain("Preview. Nothing has changed yet.");
    } else {
      await waitFor(() => expect(said()).toBe("I can't read that yet. The change proposed before may already be applied: Close shows it."));
      fireEvent.click(button("Close"));
      expect(said()).toContain("this may already be applied");
      fireEvent.click(button(/^Apply/));
      await answer({ applied: applyReply });
      expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
    }
    unmount();
  }
});

/** What the server says of the waiting proposal at this revision. */
const checkedAt = (revision: number, answer: string, change: object = {}) => () => ({
  proposal: { id: "p1", words: "lower the truss", mentions: [], selection: [], baseRevision: 3, calls: [{ tool: "move", input: { id: "truss" } }] },
  check: { answer, revision, message: null, rows: one.rows, edits: { list: [] }, ...change },
});
const at = (revision: number, objects = scene.objects) => ({ scene: { ...scene, revision, objects } });
async function waitingInSession() {
  const rail = openSession(), first = waits();
  rail.ask("lower the truss");
  await rail.answer({ ...first, waiting: { proposal: { ...first.waiting.proposal, baseRevision: 3 }, check: { ...first.waiting.check, answer: "same" } } });
  return rail;
}

it("session: a proposal is checked again by itself when the scene moves on, and Apply names the revision that was checked", async () => {
  const { go, said, button, read, calls, answer, ghosts } = await waitingInSession();
  read.check = checkedAt(4, "same");
  button(/^Apply/).focus();
  go(at(4, scene.objects.map((o) => (o.id === "a" ? { ...o, position: { x: 2, y: 0.5, z: 0 } } : o))));
  expect(button(/^Apply/).disabled).toBe(true);
  fireEvent.keyDown(screen.getByLabelText("Command"), { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(said()).toBe("Checked on revision 4: it still fits. Nothing is applied until you choose."));
  // The button that had the focus was off for a moment.
  expect(document.activeElement === screen.getByTestId("ask-status") || document.activeElement === button(/^Apply/)).toBe(true);
  expect(screen.getByRole("region", { name: "Your proposal, checked again" }).textContent).toContain("Ring truss: height 9.0 m → 7.5 m");
  expect(screen.getByRole("region", { name: "What changed since revision 3" })).toBeTruthy();
  // The change, and the old place of the platform that somebody moved.
  expect(drawn(ghosts)).toBe(2);
  expect(calls).toHaveLength(1);
  fireEvent.click(button(/^Apply to revision 4/));
  await answer({ applied: applyReply });
  expect(calls[1].body).toEqual({ proposalId: "p1", revision: 4 });
});

it("session: a new result says so; one that is lost or cannot be judged gives the reason, Ask again and Reject", async () => {
  const { go, read, button, said } = await waitingInSession();
  read.check = checkedAt(4, "new");
  go(at(4));
  expect((await screen.findByRole("region", { name: "A new proposal" })).textContent).toContain("Your words now give another change.");
  expect([!!button("Decide later"), !!button("Reject"), screen.queryByRole("button", { name: "Ask again" })]).toEqual([true, true, null]);
  read.check = checkedAt(5, "lost", { message: "Ring truss is locked: move refused", rows: [] });
  go(at(5));
  expect((await screen.findByRole("region", { name: "Your proposal no longer fits" })).textContent).toContain("Ring truss is locked: move refused");
  expect([!!button("Ask again"), !!button("Reject"), screen.queryByRole("button", { name: /^Apply|Decide later/ })]).toEqual([true, true, null]);
  read.check = checkedAt(6, "lost", { message: "Object not found: truss", rows: [] });
  go(at(6, scene.objects.slice(1)));
  await waitFor(() => expect(screen.getByRole("region", { name: "Your proposal no longer fits" }).textContent).toContain("Ring truss is not in the scene any more."));
  read.check = checkedAt(7, "ask-again", { message: "More than one object fits these words now. Ask again and pick one.", rows: [] });
  go(at(7));
  expect((await screen.findByRole("region", { name: "Your proposal has to be asked again" })).textContent).toContain("More than one object fits");
  expect(said()).toBe("Checked on revision 7: it cannot be applied. Your conversation is kept.");
});

it("session: Decide later folds it away until it is shown again, and Escape or the Apply keys do nothing to it meanwhile", async () => {
  const { go, read, button, said, calls, ghosts, input } = await waitingInSession();
  read.check = checkedAt(4, "same");
  go(at(4));
  fireEvent.click(await screen.findByRole("button", { name: "Decide later" }));
  expect(said()).toBe("The proposal waits in this session, and is checked again when you come back.");
  expect(document.activeElement).toBe(screen.getByTestId("ask-status"));
  expect([drawn(ghosts), screen.queryByTestId("stale-proposal")]).toEqual([0, null]);
  fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(input(), { key: "Escape" });
  expect(calls).toHaveLength(1);
  fireEvent.click(button("Show it again"));
  expect(button(/^Apply to revision 4/).disabled).toBe(false);
});

it("session: an Apply that loses the race says why, and one checked on a revision that is not shown yet stays off", async () => {
  const { go, read, button, said, answer } = await waitingInSession();
  read.check = checkedAt(4, "new");
  fireEvent.click(button(/^Apply/));
  await answer({ error: "The scene changed since this was checked.", details: { revision: 4 } }, 409);
  await waitFor(() => expect(said()).toBe("The scene changed just before, so nothing was applied. Reading the scene as it is now. Apply is off until it is here."));
  expect(button(/^Apply/).disabled).toBe(true);
  go(at(4));
  expect(said()).toBe("The scene changed just before, so nothing was applied. Checked on revision 4: it is a new proposal. Nothing is applied until you choose.");
  expect(button(/^Apply to revision 4/).disabled).toBe(false);
});

it("session: a check without an answer says so and can be repeated, in both layouts", async () => {
  const { go, read, button } = await waitingInSession();
  go(at(4));
  expect((await screen.findByRole("region", { name: "Your proposal could not be checked" })).textContent).toContain("x");
  expect(button(/^Apply/).disabled).toBe(true);
  read.check = checkedAt(4, "same");
  go({ variant: "overlay" });
  await waitFor(() => expect(button(/^Apply to revision 4/).disabled).toBe(false));
  expect(within(screen.getByRole("region", { name: "Proposed operations" })).getByText(/It still fits/)).toBeTruthy();
});
