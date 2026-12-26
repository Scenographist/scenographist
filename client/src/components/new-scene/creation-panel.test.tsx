import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: { id: "creator" } as { id: string } | undefined }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => auth }));
vi.mock("wouter", async (original) => ({ ...(await original<typeof import("wouter")>()), useLocation: () => ["/", navigate] }));
import { NewSceneSheet, openNewScene } from "./new-scene-sheet";
import { getQueryFn } from "@/lib/queryClient";

// #353: one shared creation sheet. Start blank and Try a sample are both
// free, go to one known destination and send one POST /api/scenes/create.

afterEach(async () => {
  const restored = screen.queryAllByRole("dialog").map((dialog) => new Promise<void>((resolve) => {
    dialog.addEventListener("focusScope.autoFocusOnUnmount", () => resolve(), { once: true });
  }));
  cleanup();
  await Promise.all(restored);
  sessionStorage.clear();
  navigate.mockReset();
  vi.unstubAllGlobals();
});

type Body = { requestId: string; project: { kind: string; id?: string; title?: string }; title: string; sample?: string; discipline: string };
function setup(projects: unknown | (() => Promise<Response>), create: (body: Body, n: number) => Promise<Response> | Response, scenes: () => Promise<Response> | Response = () => Response.json([])) {
  const writes: string[] = [];
  const bodies: Body[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") writes.push(`${init.method} ${url}`);
    if (url === "/api/scenes/create") {
      const body = JSON.parse(init!.body as string) as Body;
      bodies.push(body);
      return create(body, bodies.length);
    }
    if (url === "/api/projects") return typeof projects === "function" ? (projects as () => Promise<Response>)() : Response.json(projects);
    if (url === "/api/dashboard/scenes") return scenes();
    if (url.includes("/price")) return Response.json({ state: "known", credits: 1, usd: 0.02, unit: "credits", minutes: 1, model: "unused", readsImages: false, imagesNote: null });
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  return { writes, bodies };
}
const created = () => Response.json({ id: "scene-1", projectId: "project-1" }, { status: 201 });
const projects = [
  { id: "recent", title: "Mirror pavilion" },
  { id: "older", title: "Harbour light exhibition" },
];

it("a suggested name that arrives while the field is in use is selected, so typing replaces it", async () => {
  let answer = (_: Response) => {};
  const names = new Promise<Response>((resolve) => { answer = resolve; });
  setup(projects, created, () => names);
  act(() => openNewScene({ projectId: "recent" }));
  const field = await screen.findByLabelText<HTMLInputElement>("Scene name");
  expect(field.value).toBe("");
  field.focus();
  await act(async () => answer(Response.json([{ id: "s1", projectId: "recent", title: "Scene 1" }])));
  await waitFor(() => expect(field.value).toBe("Scene 2"));
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, "Scene 2".length]);
  // A name of the person's own is left as it is.
  fireEvent.change(field, { target: { value: "Entry court" } });
  expect(field.selectionStart).toBe(field.selectionEnd);
});

it("zero projects: proposes the project and scene together and creates both with one free request", async () => {
  const { writes, bodies } = setup([], created);
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  await within(panel).findByText("Proposed together · no project to pick");
  expect(within(panel).getAllByText("Free · 0 credits")).toHaveLength(2);
  expect(within(panel).getByText("Both free. No brief, credit balance or render queue needed.")).toBeTruthy();
  expect(within(panel).queryByLabelText("Design brief or script page")).toBeNull();
  fireEvent.change(within(panel).getByLabelText(/Project name/), { target: { value: "Synthetic first project" } });
  fireEvent.click(within(panel).getByRole("button", { name: /Create project and scene/ }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/studio/scene-1"));
  expect(writes).toEqual(["POST /api/scenes/create"]);
  expect(bodies[0]).toMatchObject({ project: { kind: "new", title: "Synthetic first project" }, title: "Scene 1" });
  expect(bodies[0].sample).toBeUndefined();
});

it("several projects: the most recent is selected, Change picks another, and Try a sample sends the sample", async () => {
  const { bodies } = setup(projects, created);
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  expect(within(panel).queryByRole("combobox", { name: "Project" })).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Change" }));
  const picker = within(panel).getByRole("combobox", { name: "Project" });
  expect(document.activeElement).toBe(picker);
  fireEvent.change(picker, { target: { value: "older" } });
  expect(within(panel).getByTestId("creation-destination").textContent).toBe("Harbour light exhibition");
  fireEvent.click(within(panel).getByRole("radio", { name: /Try a sample/ }));
  expect(within(panel).getByLabelText(/Scene name/)).toHaveProperty("value", "Harbour light exhibition");
  fireEvent.change(within(panel).getByRole("combobox", { name: "Discipline" }), { target: { value: "game" } });
  fireEvent.click(within(panel).getByRole("button", { name: /^Create scene/ }));
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ project: { kind: "existing", id: "older" }, sample: "harbour-light", discipline: "game", title: "Harbour light exhibition" });
});

it("an entry with a project (Studio) keeps that destination", async () => {
  setup(projects, created);
  act(() => openNewScene({ projectId: "older" }));
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Harbour light exhibition"));
});

it("waits for a known destination: loading disables Create, a failed list offers Retry", async () => {
  let fail = true;
  setup(() => fail ? Promise.resolve(new Response("down", { status: 503 })) : Promise.resolve(Response.json(projects)), created);
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  expect(within(panel).getByRole("button", { name: /Create/ })).toHaveProperty("disabled", true);
  const alert = await within(panel).findByRole("alert");
  expect(alert.textContent).toContain("Couldn't load projects");
  fail = false;
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  expect(within(panel).getByRole("button", { name: /^Create scene/ })).toHaveProperty("disabled", false);
});

it("a double submit sends one request, and Cancel before creating writes nothing", async () => {
  let release!: (r: Response) => void;
  const { writes } = setup(projects, () => new Promise<Response>((r) => { release = r; }));
  act(() => openNewScene());
  let panel = await screen.findByTestId("creation-panel");
  fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByTestId("creation-panel")).toBeNull());
  expect(writes).toEqual([]);
  act(() => openNewScene());
  panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  const form = screen.getByRole("form", { name: "Create a scene" });
  fireEvent.submit(form);
  fireEvent.submit(form);
  await waitFor(() => expect(writes).toEqual(["POST /api/scenes/create"]));
  // #543: a request on its way is busy, not unconfirmed.
  expect(screen.queryByTestId("creation-interrupted")).toBeNull();
  expect(screen.getByRole("button", { name: /^Creating/ })).toHaveProperty("disabled", true);
  await act(async () => { release(created()); });
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
  expect(writes).toEqual(["POST /api/scenes/create"]);
});

it("an interrupted creation keeps its choices and retries the same request once, then waits to create again", async () => {
  const { bodies } = setup(projects, (_body, n) => n < 3 ? Promise.reject(new TypeError("Failed to fetch")) : created());
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  fireEvent.click(within(panel).getByRole("radio", { name: /Try a sample/ }));
  fireEvent.click(within(panel).getByRole("button", { name: /^Create scene/ }));
  const interrupted = await screen.findByTestId("creation-interrupted");
  expect(within(interrupted).getByRole("status").textContent).toMatch(/▲\s*Not confirmed · connection lost \d/);
  expect(interrupted.textContent).toContain("Try a sample · Harbour light exhibition · Free");
  expect(interrupted.textContent).toContain("Mirror pavilion");
  expect(within(interrupted).getByRole("alert").textContent).toContain("Creation was not acknowledged");
  fireEvent.click(within(interrupted).getByRole("button", { name: "Retry once" }));
  await waitFor(() => expect(bodies).toHaveLength(2));
  // The retry is the same request: same id, same choices.
  expect(bodies[1]).toEqual(bodies[0]);
  // A second failure keeps the choices; no third retry control appears.
  const again = await within(interrupted).findByRole("button", { name: "Create scene" });
  expect(within(interrupted).queryByRole("button", { name: "Retry once" })).toBeNull();
  expect(interrupted.textContent).toContain("These choices stay here");
  fireEvent.click(again);
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/studio/scene-1"));
  expect(new Set(bodies.map((b) => b.requestId)).size).toBe(1);
});

it("a refused sample (does not fit) keeps the form and stores no retry", async () => {
  setup(projects, () => Response.json({ error: "The sample does not fit these scene dimensions; enlarge the scene or start blank" }, { status: 422 }));
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  fireEvent.click(within(panel).getByRole("radio", { name: /Try a sample/ }));
  fireEvent.click(within(panel).getByRole("button", { name: /^Create scene/ }));
  const kept = await waitFor(() => { const p = screen.getByTestId("creation-panel"); within(p).getByRole("alert"); return p; });
  expect(within(kept).getByRole("alert").textContent).toContain("does not fit");
  expect(within(kept).getByRole("radio", { name: /Try a sample/ })).toHaveProperty("checked", true);
  expect(screen.queryByTestId("creation-interrupted")).toBeNull();
  expect(sessionStorage.getItem("free-scene-creation:creator")).toBeNull();
});

it("each refusal brings its alert into view and gives focus back to Create; a field being typed in keeps it (#543)", async () => {
  const shown = vi.fn();
  Element.prototype.scrollIntoView = function () { shown(this); };
  try {
    setup(projects, () => Response.json({ error: "The scene was refused" }, { status: 422 }));
    act(() => openNewScene());
    const panel = await screen.findByTestId("creation-panel");
    await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
    const create = () => screen.getByRole("button", { name: /^Create scene/ });
    for (const n of [1, 2]) {
      create().focus();
      fireEvent.click(create());
      await waitFor(() => expect(shown).toHaveBeenCalledTimes(n));
      expect(shown).toHaveBeenLastCalledWith(screen.getByRole("alert"));
      expect(document.activeElement).toBe(create());
    }
    // Focus the person has moved is left where it is.
    screen.getByLabelText("Scene name").focus();
    fireEvent.change(screen.getByLabelText("Scene name"), { target: { value: "Scene 2" } });
    expect(document.activeElement).toBe(screen.getByLabelText("Scene name"));
    expect(shown).toHaveBeenCalledTimes(2);
  } finally { delete (Element.prototype as Partial<Element>).scrollIntoView; }
});

it("a 5xx reply may follow a commit, so it reads as not confirmed and keeps Retry once", async () => {
  const { bodies } = setup(projects, (_body, n) => n === 1 ? new Response("Bad gateway", { status: 502 }) : created());
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  fireEvent.click(within(panel).getByRole("button", { name: /^Create scene/ }));
  const interrupted = await screen.findByTestId("creation-interrupted");
  expect(within(interrupted).getByRole("status").textContent).toMatch(/▲\s*Not confirmed · connection lost \d/);
  expect(within(interrupted).getByRole("status").textContent).not.toContain("Not created");
  expect(within(interrupted).getByRole("alert").textContent).toContain("Creation was not acknowledged");
  fireEvent.click(within(interrupted).getByRole("button", { name: "Retry once" }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/studio/scene-1"));
  expect(bodies[1]).toEqual(bodies[0]);
});

it("a refusal resets the attempts, so a later lost reply still offers Retry once", async () => {
  const { bodies } = setup(projects, (_body, n) => n === 1
    ? Response.json({ error: "The sample does not fit these scene dimensions; enlarge the scene or start blank" }, { status: 422 })
    : Promise.reject(new TypeError("Failed to fetch")));
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  fireEvent.click(within(panel).getByRole("radio", { name: /Try a sample/ }));
  fireEvent.click(within(panel).getByRole("button", { name: /^Create scene/ }));
  await waitFor(() => expect(within(screen.getByTestId("creation-panel")).getByRole("alert").textContent).toContain("does not fit"));
  fireEvent.click(within(screen.getByTestId("creation-panel")).getByRole("radio", { name: /Start blank/ }));
  fireEvent.click(within(screen.getByTestId("creation-panel")).getByRole("button", { name: /^Create scene/ }));
  const interrupted = await screen.findByTestId("creation-interrupted");
  expect(bodies).toHaveLength(2);
  expect(within(interrupted).getByRole("button", { name: "Retry once" })).toHaveProperty("disabled", false);
  expect(interrupted.textContent).not.toContain("These choices stay here");
});

it("two submits in the same tick, before the busy state renders, still send one request", async () => {
  let release!: (r: Response) => void;
  const { writes } = setup(projects, () => new Promise<Response>((r) => { release = r; }));
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  const form = screen.getByRole("form", { name: "Create a scene" });
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await waitFor(() => expect(writes).toEqual(["POST /api/scenes/create"]));
  await act(async () => { release(created()); });
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
  expect(writes).toEqual(["POST /api/scenes/create"]);
});

it("More options holds discipline, scene size and the brief; Write a brief instead opens the brief flow", async () => {
  setup(projects, created);
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  const more = panel.querySelector("details")!;
  expect(more.open).toBe(false);
  expect(within(more).getByRole("combobox", { name: "Discipline" })).toBeTruthy();
  expect(within(more).getByLabelText(/Set scene size/)).toBeTruthy();
  fireEvent.click(within(more).getByRole("button", { name: "Write a brief instead" }));
  expect(await screen.findByLabelText("Design brief or script page")).toBeTruthy();
});
