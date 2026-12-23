import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { SceneCreation } from "@shared/scene-creation";
const auth = vi.hoisted(() => ({ user: { id: "notice-a" } as { id: string } | undefined }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => auth }));
vi.mock("wouter", async (original) => ({ ...(await original<typeof import("wouter")>()), useLocation: () => ["/", navigate] }));
import { CreationNotice } from "./creation-notice";
import { NewSceneSheet, openNewScene } from "./new-scene-sheet";
import { getQueryFn } from "@/lib/queryClient";

// #543 F6, F16, F19: only the server's record settles an unconfirmed creation.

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

const request: SceneCreation = {
  requestId: "0b0f5a0e-5b0c-4b7e-9a53-6f6d1f2f3a4b", project: { kind: "existing", id: "older" }, title: "Synthetic lost",
  discipline: "game", bounds: { width: 9, depth: 7, height: 4 }, sample: "three-room",
};
const other: SceneCreation = { ...request, requestId: "9c5b94b1-35ad-49bb-b118-8e8fc24abf80", title: "Other account's scene" };
const store = (id: string, value: SceneCreation) => sessionStorage.setItem(`free-scene-creation:${id}`, JSON.stringify(value));
const kept = (id = auth.user!.id) => sessionStorage.getItem(`free-scene-creation:${id}`) !== null;
const saved = () => Response.json({ state: "saved", scene: { id: "scene-9", projectId: "older", title: "Synthetic lost" } });
const absent = () => Response.json({ error: "No saved scene is recorded for this request" }, { status: 404 });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const refusal = (status: number, error = "Refused") => Response.json({ error }, { status });
type Reply = () => Response | Promise<Response>;

function setup({ account, lookup, create = offline, page = true }: { account: string; lookup: Reply; create?: Reply; page?: boolean }) {
  auth.user = { id: account };
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.startsWith("/api/scene-creations/")) return lookup();
    if (url === "/api/scenes/create") return create();
    if (url === "/api/projects") return Response.json([{ id: "recent", title: "Mirror pavilion" }, { id: "older", title: "Harbour light exhibition" }]);
    if (url.includes("/price")) return Response.json({ state: "known", credits: 1, usd: 0.02, unit: "credits", minutes: 1, model: "unused", readsImages: false, imagesNote: null });
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  const app = () => <QueryClientProvider client={client}>{page && <CreationNotice />}<NewSceneSheet /></QueryClientProvider>;
  const view = render(app());
  return { calls, rerender: () => view.rerender(app()), writes: () => calls.filter((call) => !call.startsWith("GET")) };
}

it("a request the server committed is cleared and named, with the way to its scene, and nothing is sent", async () => {
  store("saved-a", request);
  const { writes } = setup({ account: "saved-a", lookup: saved });
  const notice = await screen.findByTestId("creation-notice");
  await waitFor(() => expect(notice.isConnected ? notice.textContent : screen.getByTestId("creation-notice").textContent).toContain("“Synthetic lost” was saved"));
  expect(kept()).toBe(false);
  const link = within(screen.getByTestId("creation-notice")).getByRole("link", { name: "Open scene" });
  expect(link.getAttribute("href")).toBe("/studio/scene-9");
  act(() => openNewScene());
  expect(await screen.findByTestId("creation-panel")).toBeTruthy();
  expect(screen.queryByTestId("creation-interrupted")).toBeNull();
  expect(screen.getByTestId("creation-recovered").textContent).toContain("“Synthetic lost” was saved");
  fireEvent.click(within(screen.getByTestId("creation-recovered")).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByTestId("creation-recovered")).toBeNull();
  expect(writes()).toEqual([]);
});

it.each([
  ["the server has no scene for it", absent, "No saved scene was found for it"],
  ["the server cannot be reached", offline, "could not be checked"],
  ["the server fails", () => refusal(500), "could not be checked"],
  ["the answer is not one the page knows", () => Response.json([{ title: "Synthetic lost" }]), "could not be checked"],
])("keeps a request not confirmed when %s", async (_name, lookup, text) => {
  store("open-a", request);
  const { writes } = setup({ account: "open-a", lookup });
  await waitFor(() => expect(screen.getByTestId("creation-notice").textContent).toContain(text));
  expect(screen.getByTestId("creation-notice").textContent).toContain("“Synthetic lost” is not confirmed");
  expect(kept()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Continue scene" }));
  const interrupted = await screen.findByTestId("creation-interrupted");
  expect(within(interrupted).getByRole("status").textContent).toContain("Not confirmed");
  expect(screen.queryByTestId("creation-notice")).toBeNull(); // The sheet speaks for it now.
  expect(writes()).toEqual([]);
});

it("says a saved scene has been deleted since, without offering to open it", async () => {
  store("deleted-a", request);
  setup({ account: "deleted-a", lookup: () => Response.json({ state: "deleted" }) });
  await waitFor(() => expect(screen.getByTestId("creation-notice").textContent).toContain("has been deleted since"));
  expect(screen.queryByRole("link", { name: "Open scene" })).toBeNull();
  expect(kept()).toBe(false);
});

it("shows each account only its own request and answer", async () => {
  store("own-a", request);
  const { rerender } = setup({ account: "own-a", lookup: saved });
  await waitFor(() => expect(screen.getByTestId("creation-notice").textContent).toContain("was saved"));
  auth.user = { id: "own-b" };
  rerender();
  expect(screen.queryByTestId("creation-notice")).toBeNull();
  store("own-c", other);
  auth.user = { id: "own-c" };
  rerender();
  expect(screen.getByTestId("creation-notice").textContent).toContain("Other account's scene");
  expect(screen.getByTestId("creation-notice").textContent).not.toContain("Synthetic lost");
});

async function fillAndCreate() {
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  fireEvent.change(within(panel).getByLabelText(/Scene name/), { target: { value: "Kept name" } });
  fireEvent.click(within(panel).getByRole("button", { name: /^Create scene/ }));
}

it.each([
  [403, "does not allow this account"],
  [404, "Choose another destination"],
  [413, "Refused. Nothing was created"],
  [422, "Refused. Nothing was created"],
])("a first attempt refused with %i says why, keeps the form and drops the request", async (status, text) => {
  const { calls } = setup({ account: `first-${status}`, lookup: offline, create: () => refusal(status), page: false });
  await fillAndCreate();
  const alert = await within(await screen.findByTestId("creation-panel")).findByRole("alert");
  expect(alert.textContent).toContain(text);
  expect(alert.textContent).not.toMatch(/acknowledged|reply|\d{3}:|\{/);
  expect(screen.queryByTestId("creation-interrupted")).toBeNull();
  await waitFor(() => expect(screen.getByLabelText(/Scene name/)).toHaveProperty("value", "Kept name"));
  expect(kept()).toBe(false);
  expect(calls.some((call) => call.includes("/api/scene-creations/"))).toBe(false); // Nothing earlier to ask about.
});

it.each([[401, "Sign in again"], [429, "Wait a minute"]])("%i keeps the request, says what to do and does not use up Retry once", async (status, text) => {
  let attempts = 0;
  setup({ account: `later-${status}`, lookup: absent, page: false,
    create: () => ++attempts < 4 ? refusal(status) : Response.json({ id: "scene-1", projectId: "recent" }, { status: 201 }) });
  await fillAndCreate();
  for (let n = 1; n <= 3; n++) {
    const interrupted = await screen.findByTestId("creation-interrupted");
    await waitFor(() => expect(within(interrupted).getByRole("button", { name: "Retry once" })).toHaveProperty("disabled", false));
    expect(attempts).toBe(n);
    expect(within(interrupted).getByRole("status").textContent).toContain("Not created · refused");
    expect(within(interrupted).getByRole("alert").textContent).toContain(text);
    expect(interrupted.textContent).not.toMatch(/not acknowledged|reply was lost/);
    expect(!!within(interrupted).queryByRole("link", { name: "Sign in in a new tab" })).toBe(status === 401);
    expect(kept()).toBe(true);
    fireEvent.click(within(interrupted).getByRole("button", { name: "Retry once" }));
  }
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/studio/scene-1"));
});

it("a refused retry does not hide a scene the lost first attempt saved", async () => {
  let attempts = 0;
  setup({ account: "retry-saved", lookup: saved, create: () => ++attempts === 1 ? offline() : refusal(403), page: false });
  await fillAndCreate();
  fireEvent.click(await screen.findByRole("button", { name: "Retry once" }));
  expect((await screen.findByTestId("creation-recovered")).textContent).toContain("was saved");
  expect(kept()).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a refused retry stays not confirmed while the first attempt cannot be checked", async () => {
  let attempts = 0;
  setup({ account: "retry-unknown", lookup: offline, create: () => ++attempts === 1 ? offline() : refusal(403), page: false });
  await fillAndCreate();
  fireEvent.click(await screen.findByRole("button", { name: "Retry once" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("still not known"));
  expect(screen.getByTestId("creation-interrupted").textContent).toContain("Not confirmed");
  expect(kept()).toBe(true);
});

it("a stored request refused after reopening puts its own choices back in the form", async () => {
  store("restore-a", request);
  setup({ account: "restore-a", lookup: absent, create: () => refusal(403), page: false });
  act(() => openNewScene());
  await waitFor(() => expect(within(screen.getByTestId("creation-interrupted")).getByRole("status").textContent).toContain("no saved scene was found"));
  fireEvent.click(screen.getByRole("button", { name: "Retry once" }));
  const panel = await screen.findByTestId("creation-panel");
  expect(within(panel).getByRole("alert").textContent).toContain("Nothing was created");
  expect(within(panel).getByLabelText(/Scene name/)).toHaveProperty("value", "Synthetic lost");
  expect(within(panel).getByRole("radio", { name: /Try a sample/ })).toHaveProperty("checked", true);
  expect(within(panel).getByTestId("creation-destination").textContent).toBe("Harbour light exhibition");
  expect(within(panel).getByRole("combobox", { name: "Discipline" })).toHaveProperty("value", "game");
  expect(within(panel).getByRole("textbox", { name: "Scene width" })).toHaveProperty("value", "9");
});

it("a reply that arrives after the sheet was closed is told on the page, and nothing opens by itself", async () => {
  let accept!: (r: Response) => void;
  setup({ account: "late-a", lookup: absent, create: () => new Promise<Response>((resolve) => { accept = resolve; }) });
  await fillAndCreate();
  await waitFor(() => expect(accept).toBeTruthy());
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => accept(Response.json({ id: "scene-late", projectId: "recent", title: "Kept name" }, { status: 201 })));
  await waitFor(() => expect(screen.getByTestId("creation-notice").textContent).toContain("“Kept name” was saved"));
  expect(navigate).not.toHaveBeenCalled();
  expect(kept()).toBe(false);
});

it("Start a different scene names the scene the request had saved, or leaves the request behind", async () => {
  store("different-a", request);
  let reach = false;
  const { writes } = setup({ account: "different-a", lookup: () => reach ? saved() : offline(), page: false });
  act(() => openNewScene());
  const interrupted = await screen.findByTestId("creation-interrupted");
  await waitFor(() => expect(within(interrupted).getByRole("status").textContent).toContain("could not be checked"));
  reach = true;
  fireEvent.click(within(interrupted).getByRole("button", { name: "Start a different scene" }));
  expect((await screen.findByTestId("creation-recovered")).textContent).toContain("“Synthetic lost” was saved");
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(within(panel).getByTestId("creation-destination").textContent).toBe("Mirror pavilion"));
  expect(writes()).toEqual([]);
});

it("choices the browser cannot store are not reported as a lost reply", async () => {
  setup({ account: "blocked-a", lookup: absent, page: false });
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("QuotaExceededError"); });
  try {
    await fillAndCreate();
    const alert = await within(screen.getByTestId("creation-panel")).findByRole("alert");
    expect(alert.textContent).toContain("could not be sent");
    expect(alert.textContent).not.toContain("acknowledged");
  } finally { setItem.mockRestore(); }
});
