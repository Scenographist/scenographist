// Studio with no credits available (#1078), against synthetic accounts, packs and prices only. No payment page is opened.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import type { FundedCredits } from "@shared/credit-account";
import type { Scene, SceneObject } from "@shared/scene";
import type { GenerationJob } from "@shared/dress";
import { newWorldObject } from "@shared/world";
import { stripeRedirect } from "@/lib/plan-checkout";
import { queryClient } from "@/lib/queryClient";
import { sessionDesk } from "@/lib/session-desk";
import { CommandRail } from "./command-rail";
import { DressAllSheet, DressControls, useSceneJobs } from "./dress";
import { FromImage } from "./from-image";
import { walkedScenes } from "./guided-studio";
import { Guided, guidedTools } from "./guided-studio.fixture";
import { NoCredits, NoCreditsNote, useNoCredits, type Empty } from "./no-credits";
import { SplitParts } from "./split-parts";
import { WorldInspector } from "./world-inspector";

vi.mock("./viewport", () => ({ Viewport: () => null }));

const M = 1_000_000;
const funded = (extra: Partial<FundedCredits> = {}): FundedCredits =>
  ({ status: "funded", unit: "microcredits", available: 0, reserved: 0, spent: 5 * M, debt: 0, frozen: false, lots: [], held: { count: 0 }, ...extra });
const unfunded = { status: "unfunded", unit: "microcredits", available: null, reserved: null, spent: null };
const closed = { offered: false, reason: "price_missing", packs: [], expiresAfterDays: null };
const onSale = { offered: true, reason: "ok", packs: [{ id: "few", credits: 7, amount: 1100, currency: "eur" }], expiresAfterDays: null };
const product = (tier: string) => ({ id: `p-${tier}`, name: tier, description: null, active: true, metadata: { tier },
  prices: [{ id: `price-${tier}`, unit_amount: 1200, currency: "usd", active: true, lookup_key: tier, recurring: { interval: "month" } }] });
const commands = (state: string, message = "Written requests are switched off here.") => ({ contract: "scenographist.capabilities/v1", capabilities: [{ id: "analysis.commands", state, message }] });

const bench: SceneObject = {
  id: "bench", parentId: null, name: "Bench", group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.25, z: 3 }, size: { width: 3, height: 0.5, depth: 0.6 }, rotation: { x: 0, y: 0, z: 0 },
  status: "draft", provenance: "exact", asset: "users/u/models/a.glb", material: null, notes: null, visible: true, locked: false,
};
const scene: Scene = { id: "scene", projectId: "project", title: "Gallery A", discipline: "stage", revision: 3, settings: {}, bounds: { width: 24, depth: 18, height: 12 }, objects: [bench] };

type Answer = object | number | Promise<Response>;
let answers: Record<string, Answer>, posts: { url: string; body: any }[], reads: string[];
beforeEach(() => {
  posts = []; reads = [];
  answers = {
    "/api/billing/credits": funded(), "/api/billing/credits/top-ups": closed, "/api/stripe/products": { data: [] }, "/api/capabilities": commands("available"),
    "/api/dress/options": { qualityProvider: { draft: "meshy", final: "meshy" }, unit: "credits", usdPerCredit: 0.01, providers: [] }, "/api/scenes/scene/dress/jobs": { jobs: [], creditsSpent: 0 },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") posts.push({ url, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    else reads.push(url);
    const answer = answers[url] ?? [];
    return typeof answer === "number" ? new Response("{}", { status: answer }) : answer instanceof Promise ? answer : Response.json(answer);
  }));
  queryClient.setQueryData(["/api/auth/user"], { id: "ada", email: "ada@example.test", subscriptionTier: "concept" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  walkedScenes.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What the Studio page does with the balance. */
function Page({ jobs, children }: { jobs?: string; children: ReactNode }) {
  return <NoCredits.Provider value={useNoCredits(jobs)}>{children}</NoCredits.Provider>;
}
const inPage = (children: ReactNode, jobs?: string) => <QueryClientProvider client={queryClient}><Page jobs={jobs}>{children}</Page></QueryClientProvider>;
const empty: Empty = { why: "No credits are left.", frozen: false };
/** A panel alone, in a Studio whose balance is known. */
const atZero = (children: ReactNode, value: Empty | null = empty) => render(<QueryClientProvider client={queryClient}><NoCredits.Provider value={value}>{children}</NoCredits.Provider></QueryClientProvider>);

function Studio({ objects = [bench], start = [], mobile = false, onPay }: { objects?: SceneObject[]; start?: string[]; mobile?: boolean; onPay?: () => void }) {
  const [selected, setSelected] = useState(start), now = { ...scene, objects };
  return <Guided scene={now} selected={selected} tool="select" mobile={mobile} onSelect={(id) => setSelected([id])} setSelected={setSelected} onEdit={() => {}} disabled={false} assetUrl={(key) => key}
    history={{ pending: false, canUndo: true, canRedo: false, undo: async () => {}, redo: async () => {} }} connection="live" view="perspective" onViewChange={() => {}} onCamera={() => {}}
    onWorkspace={() => {}} onNext={() => {}} tools={guidedTools()} placeKeyAvailable guidedRef={{ current: null }} onPay={onPay}
    ask={<CommandRail variant="bar" sheet={mobile} scene={now} selected={selected} onGhosts={() => {}} onApplied={() => {}} />} />;
}
const studio = (props: Parameters<typeof Studio>[0] = {}) => render(inPage(<Studio {...props} />));
const line = () => screen.findByTestId("no-credits");
const words = async () => (await line()).querySelector("p")!.textContent;
const settled = () => waitFor(() => { expect(reads).toContain("/api/billing/credits"); expect(queryClient.isFetching()).toBe(0); });
const STILL = " Generating needs credits. Editing and asking for changes still work.";

it.each<[string, Partial<FundedCredits>, string]>([
  ["used up", {}, "No credits are left."],
  ["all reserved", { reserved: 3 * M, lots: [{ origin: "top_up", remaining: 3 * M, expiresAt: null }] }, "Every credit left is reserved for requests that are not settled yet."],
  ["owed", { debt: 2 * M }, "A payment was taken back after its credits were used. New credits cover what is owed first, and new paid work is paused until then."],
  ["disputed", { frozen: true }, "A payment on this account is disputed. New paid work is paused until the dispute is decided."],
])("says what is true: %s", async (_case, account, why) => {
  answers["/api/billing/credits"] = funded(account);
  studio();
  expect(await words()).toBe(why + STILL);
  expect(document.body.textContent).not.toMatch(/scenographer|token/i);
  // Said once to a screen reader, in full.
  expect(screen.getByTestId("guided-announcer").textContent).toBe(why + STILL);
  expect(within(await line()).queryByRole("status")).toBeNull();
});

it.each<[string, Answer]>([
  ["credits left", funded({ available: 1 })], ["an account that never had credits", unfunded], ["a failed read", 503], ["an unreadable answer", { status: "funded", available: null }],
  ["a read under way", new Promise<Response>(() => {})],
])("shows nothing for %s", async (_case, answer) => {
  answers["/api/billing/credits"] = answer;
  answers["/api/billing/credits/top-ups"] = onSale;
  studio();
  await waitFor(() => expect(reads).toContain("/api/billing/credits"));
  await new Promise((done) => setTimeout(done, 30));
  expect(screen.queryByTestId("no-credits")).toBeNull();
  expect(screen.getByTestId("guided-announcer").textContent).toBe("");
});

it("leaves the reason that written requests are off, and then promises only editing", async () => {
  answers["/api/capabilities"] = commands("disabled");
  studio();
  expect(await words()).toBe("No credits are left. Generating needs credits. Editing by hand still works.");
  expect(screen.getByTestId("command-rail-unavailable").textContent).toContain("Written requests are switched off here.");
});

it("offers credits and plans only when they can be bought", async () => {
  const view = studio();
  await line();
  await settled();
  expect(within(await line()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Edit by hand"]);
  expect(within(await line()).queryByRole("link")).toBeNull();
  view.unmount(); queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "/api/auth/user" });
  answers["/api/billing/credits/top-ups"] = onSale;
  // Production is not open, whatever Stripe lists.
  answers["/api/stripe/products"] = { data: [product("production")] };
  const second = studio();
  await within(await line()).findByRole("button", { name: "Add credits" });
  await settled();
  expect(within(await line()).queryByRole("link")).toBeNull();
  second.unmount(); queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "/api/auth/user" });
  // The server refuses a purchase while a payment is disputed.
  answers["/api/billing/credits"] = funded({ frozen: true });
  answers["/api/stripe/products"] = { data: [product("studio")] };
  studio();
  expect((await within(await line()).findByRole("link", { name: "See plans" })).getAttribute("href")).toBe("/settings/plans");
  await settled();
  expect(within(await line()).queryByRole("button", { name: "Add credits" })).toBeNull();
});

it("Edit by hand goes to the size of the selected object, or to the object list", async () => {
  const view = studio({ start: ["bench"] });
  fireEvent.click(within(await line()).getByRole("button", { name: "Edit by hand" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Width"));
  view.unmount();
  for (const props of [{}, { objects: [{ ...bench, locked: true }], start: ["bench"] }]) {
    const view = studio(props);
    fireEvent.click(within(await line()).getByRole("button", { name: "Edit by hand" }));
    expect(screen.getByRole("listbox", { name: "Scene objects" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Objects and layers/ }));
    view.unmount();
  }
});

it("on a phone it is in the Ask sheet, is said when that opens, and hands over to the size sheet or the list", async () => {
  const view = studio({ mobile: true });
  await line();
  await settled();
  const said = () => screen.getByTestId("guided-announcer").textContent;
  expect(said()).toBe("");
  const ask = () => fireEvent.click(within(screen.getByRole("navigation", { name: "Studio actions" })).getByRole("button", { name: "Ask" }));
  ask();
  expect(said()).toBe(`No credits are left.${STILL}`);
  fireEvent.click(within(await line()).getByRole("button", { name: "Edit by hand" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("option", { name: "Bench" })));
  view.unmount();
  studio({ mobile: true, start: ["bench"] });
  await line();
  ask();
  fireEvent.click(within(await line()).getByRole("button", { name: "Edit by hand" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Width")));
});

it("keeps the purchase open while the balance is read again, and the words and selection behind it", async () => {
  answers["/api/billing/credits/top-ups"] = onSale;
  answers["/api/billing/credits/top-up"] = { url: "https://checkout.stripe.test/one" };
  const go = vi.spyOn(stripeRedirect, "go").mockImplementation(() => {}), onPay = vi.fn();
  studio({ start: ["bench"], onPay });
  const field = screen.getByRole("combobox", { name: "Command" }) as HTMLInputElement;
  fireEvent.change(field, { target: { value: "move the bench" } });
  const add = await within(await line()).findByRole("button", { name: "Add credits" });
  await settled();
  answers["/api/billing/credits"] = 503;
  fireEvent.click(add);
  const dialog = await screen.findByRole("dialog", { name: "Add credits" });
  await settled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Continue to payment" }));
  await waitFor(() => expect(go).toHaveBeenCalledWith("https://checkout.stripe.test/one"));
  expect(onPay).toHaveBeenCalledTimes(1);
  expect(posts.map((post) => post.url)).toEqual(["/api/billing/credits/top-up"]);
  expect(field.value).toBe("move the bench");
  expect(screen.getByRole("toolbar", { name: "Bench", hidden: true })).toBeTruthy();
});

it("keeps a typed request without a session in this tab for the same account and scene, once, and sends nothing", () => {
  const desk = (account: string, id = "scene") => sessionDesk(queryClient, account, { ...scene, id }, null);
  const first = desk("ada");
  first.memory.current = { text: "move the @Bench", mentions: [{ id: "bench", name: "Bench" }] } as never;
  expect(first.unsaved()).toBe(true);
  first.leaveToPay("ada");
  expect(first.unsaved()).toBe(false);
  // The same page again, and other words: nothing old is kept.
  first.memory.current = { text: "move", mentions: [] } as never;
  first.typed();
  expect([sessionStorage.length, first.unsaved()]).toEqual([0, true]);
  first.memory.current = { text: "move the @Bench", mentions: [{ id: "bench", name: "Bench" }] } as never;
  first.leaveToPay("ada");
  // The page is loaded again.
  queryClient.clear();
  const after = new (queryClient.constructor as new () => typeof queryClient)();
  const again = (account: string, id = "scene") => sessionDesk(after, account, { ...scene, id }, null).memory.current?.text;
  expect([again("bob"), again("ada", "other"), again("ada")]).toEqual([undefined, undefined, "move the @Bench"]);
  expect(sessionStorage.length).toBe(0);
  expect(posts).toEqual([]);
});

it("gives the words back at the address of a session that cannot be used, and not to another session", () => {
  const Client = queryClient.constructor as new () => typeof queryClient;
  const gone = sessionDesk(new Client(), "ada", scene, "archived");
  gone.memory.current = { text: "move the bench", mentions: [] } as never;
  // As it is once the session was read and found archived.
  gone.state = { ...gone.state, sessionId: null, problem: "archived" };
  gone.leaveToPay("ada");
  const after = (asked: string | null) => sessionDesk(new Client(), "ada", scene, asked);
  expect(after("another").memory.current?.text).toBeUndefined();
  const back = after("archived");
  expect([back.memory.current?.text, back.unsaved(), sessionStorage.length]).toEqual(["move the bench", true, 0]);
  expect(posts).toEqual([]);
});

it("reads the balance again when a job of the scene ends", async () => {
  const view = render(inPage(<Studio />, "j1 running"));
  await line();
  await settled();
  answers["/api/billing/credits"] = funded({ available: 4 * M });
  view.rerender(inPage(<Studio />, "j1 failed"));
  await waitFor(() => expect(screen.queryByTestId("no-credits")).toBeNull());
});

/** As the page does it: the scene's own jobs, and nothing passed in by hand. */
function LivePage({ children }: { children: ReactNode }) {
  const jobs = useSceneJobs("scene").data?.jobs;
  return <Page jobs={jobs?.map((j) => `${j.id} ${j.status}`).join()}>{children}</Page>;
}
const live = (children: ReactNode) => render(<QueryClientProvider client={queryClient}><LivePage>{children}</LivePage></QueryClientProvider>);
/** Every paid start takes the last credits, as the job `id`. */
const takesTheLast = (id: string, started: object) => vi.mocked(fetch).mockImplementation(async (input, init) => {
  const url = String(input);
  if (init?.method !== "POST") reads.push(url);
  if (init?.method !== "POST" || url === "/api/assets") return Response.json(answers[url] ?? []);
  posts.push({ url, body: null });
  answers["/api/billing/credits"] = funded({ reserved: 3 * M, lots: [{ origin: "top_up", remaining: 3 * M, expiresAt: null }] });
  ends(id, "running");
  return Response.json(started, { status: 202 });
});
const ends = (id: string, status: string) => { answers["/api/scenes/scene/dress/jobs"] = { jobs: [{ id, status }], creditsSpent: 0 }; };

it("a Split that takes the last credits says so, and its Retry works once they are given back", async () => {
  const base = "/api/scenes/scene/objects/bench/split", split = (status: string) => ({ jobs: [{ id: "s1", status, progress: 0, error: status === "failed" ? "Timed out" : null }] });
  answers[`${base}/estimate`] = { provider: "tripo", unavailable: null, price: { credits: 3, usd: 0.06, minutes: 2 }, unit: "credits", hasModel: true, granularities: ["balanced"], notice: "" };
  answers["/api/billing/credits"] = funded({ available: 3 * M });
  takesTheLast("s1", split("running"));
  live(<><SplitParts sceneId="scene" object={bench} disabled={false} /><NoCreditsNote id="elsewhere" /></>);
  const start = await screen.findByRole("button", { name: "Split into parts" });
  await settled();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    answers[`${base}/jobs`] = split("running");
    fireEvent.click(start);
    expect((await screen.findByText(/^Every credit/)).textContent).toContain("Every credit left is reserved");
    // The job has ended for everyone, and its credits come back a moment later.
    answers[`${base}/jobs`] = split("failed");
    ends("s1", "failed");
    await vi.advanceTimersByTimeAsync(5_500);
    expect(await screen.findByRole("button", { name: "Retry split" })).toHaveProperty("disabled", true);
    answers["/api/billing/credits"] = funded({ available: 3 * M });
    await vi.advanceTimersByTimeAsync(5_500);
    expect(screen.getByRole("button", { name: "Retry split" })).toHaveProperty("disabled", false);
    expect(screen.queryByTestId("no-credits-note")).toBeNull();
  } finally { vi.useRealTimers(); }
});

it.each(["Generate", "Retry"])("a World's %s that takes the last credits says so", async (name) => {
  const world = { ...newWorldObject("w1", { width: 20, depth: 16, height: 10 }, "Backlot", { prompt: "A city at dusk" } as never), provenance: "visual only" } as SceneObject;
  if (name === "Retry") world.params = { ...world.params, state: "failed", error: "Timed out" } as never;
  answers["/api/scenes/scene/worlds/estimate"] = { approved: true, provider: "worldlabs", unit: "credits", usdPerCredit: 0.02, draft: { credits: 8, usd: 0.16, minutes: 1 }, final: { credits: 80, usd: 1.6, minutes: 5 } };
  answers["/api/scenes/scene/worlds/w1/jobs"] = [{ id: "j0", status: "failed", quality: "draft", supersededBy: null }];
  answers["/api/billing/credits"] = funded({ available: 8 * M });
  takesTheLast("w", {});
  live(<><WorldInspector scene={{ ...scene, objects: [world] }} object={world} onEdit={() => {}} disabled={false} /><NoCreditsNote id="elsewhere" /></>);
  fireEvent.change(await screen.findByLabelText("World prompt"), { target: { value: "A city at dusk" } });
  const start = await screen.findByRole("button", { name: new RegExp(`^${name} · 8 credits`) });
  await settled();
  fireEvent.click(start);
  await waitFor(() => expect(document.getElementById("elsewhere")?.textContent).toContain("Every credit left is reserved"));
  expect(posts).toHaveLength(1);
});

it("a layout From image that takes the last credits says so", async () => {
  answers["/api/assets"] = { key: "users/u/a.png" };
  answers["/api/scenes/scene/image-layouts/estimate"] = { configured: true, provider: "sam3d", price: { credits: 16, minutes: 5 }, unit: "credits" };
  answers["/api/billing/credits"] = funded({ available: 16 * M });
  takesTheLast("i1", { jobId: "i1" });
  answers["/api/scenes/scene/image-layouts/i1"] = { status: "running", error: null, objects: [] };
  live(<><FromImage scene={scene} /><NoCreditsNote id="elsewhere" /></>);
  fireEvent.change(screen.getByLabelText("Reference image"), { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
  await screen.findByText("Estimate · 16 credits");
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Make blockout" }));
  await waitFor(() => expect(document.getElementById("elsewhere")?.textContent).toContain("Every credit left is reserved"));
});

/* ------------------------------------------------------- what has a price */

const estimate = (objects: { objectId: string; quality: string }[]) => ({ unit: "credits", totalCredits: 5 * objects.length, totalMinutes: 2, objects: objects.map((o) => ({ ...o, provider: "meshy", credits: 5, minutes: 2 })) });
const priced = () => vi.mocked(fetch).mockImplementation(async (input, init) => {
  const url = String(input);
  if (url.endsWith("/estimate") && init?.method === "POST") return Response.json(estimate(JSON.parse(String(init.body)).objects));
  if (init?.method === "POST") posts.push({ url, body: null });
  return Response.json(answers[url] ?? []);
});
const refuses = (button: HTMLElement) => {
  expect(button).toHaveProperty("disabled", true);
  const why = document.getElementById(button.getAttribute("aria-describedby")!)!;
  expect(why.textContent).toBe("No credits are left. This needs credits, so it cannot start now.");
  fireEvent.click(button);
};

it("Dress, Retry and Regenerate say why and send nothing", async () => {
  priced();
  answers["/api/scenes/scene/objects/bench/candidates"] = [{ id: "j1", kind: "object", status: "failed", objectId: "bench", quality: "draft", provider: "meshy", supersededBy: null, error: "Timed out" } as GenerationJob];
  atZero(<DressControls scene={scene} object={bench} />);
  await screen.findAllByRole("button", { name: "Retry · 5 credits" });
  for (const name of ["draft", "final", "Retry · 5 credits", "Regenerate · 5 credits"]) for (const button of screen.getAllByRole("button", { name })) refuses(button);
  expect(screen.getAllByTestId("no-credits-note")).toHaveLength(1);
  expect(posts).toEqual([]);
});

it("Dress all says why and sends nothing, and starts when there are credits", async () => {
  priced();
  answers["/api/scenes/scene/dress-all"] = { jobs: [] };
  const open = { ...scene, objects: [{ ...bench, status: "blockout" as const, asset: null }] };
  const view = atZero(<DressAllSheet scene={open} open onOpenChange={() => {}} />);
  refuses(await screen.findByRole("button", { name: "Start · 5 credits" }));
  expect(posts).toEqual([]);
  view.unmount();
  atZero(<DressAllSheet scene={open} open onOpenChange={() => {}} />, null);
  fireEvent.click(await screen.findByRole("button", { name: "Start · 5 credits" }));
  await waitFor(() => expect(posts.map((p) => p.url)).toEqual(["/api/scenes/scene/dress-all"]));
});

it("Split into parts and its Retry say why, and another reason is not replaced", async () => {
  const quote = { provider: "tripo", unavailable: null as string | null, price: { credits: 3, usd: 0.06, minutes: 2 }, unit: "credits", hasModel: true, granularities: ["balanced"], notice: "" };
  const base = "/api/scenes/scene/objects/bench/split";
  answers[`${base}/estimate`] = quote;
  answers[`${base}/jobs`] = { jobs: [{ id: "j1", status: "failed", progress: 0, error: "Timed out" }] };
  const view = atZero(<SplitParts sceneId="scene" object={bench} disabled={false} />);
  refuses(await screen.findByRole("button", { name: "Split into parts" }));
  refuses(await screen.findByRole("button", { name: "Retry split" }));
  expect(posts).toEqual([]);
  view.unmount();
  answers[`${base}/estimate`] = { ...quote, unavailable: "The split provider is not set up" };
  atZero(<SplitParts sceneId="scene" object={bench} disabled={false} />);
  expect(await screen.findByText("The split provider is not set up")).toBeTruthy();
  expect(screen.queryByTestId("no-credits-note")).toBeNull();
});

it("From image says why and starts nothing, also while its price is not known", async () => {
  let quote: (answer: Response) => void = () => {};
  answers["/api/assets"] = { key: "users/u/a.png" };
  answers["/api/scenes/scene/image-layouts/estimate"] = new Promise<Response>((done) => { quote = done; });
  atZero(<FromImage scene={scene} />);
  fireEvent.change(screen.getByLabelText("Reference image"), { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
  const make = await screen.findByRole("button", { name: "Make blockout" });
  refuses(make);
  quote(Response.json({ configured: true, provider: "sam3d", price: { credits: 16, minutes: 5 }, unit: "credits" }));
  await screen.findByText("Estimate · 16 credits");
  refuses(make);
  expect(posts.map((p) => p.url)).toEqual(["/api/assets"]);
});

it("a World says why and sends nothing", async () => {
  const world = { ...newWorldObject("w1", { width: 20, depth: 16, height: 10 }, "Backlot", { prompt: "A city at dusk" } as never), provenance: "visual only" } as SceneObject;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (init?.method === "POST") posts.push({ url: String(input), body: null });
    return Response.json(String(input).includes("estimate") ? { approved: true, provider: "worldlabs", unit: "credits", usdPerCredit: 0.02, draft: { credits: 8, usd: 0.16, minutes: 1 }, final: { credits: 80, usd: 1.6, minutes: 5 } } : answers[String(input)] ?? []);
  });
  atZero(<WorldInspector scene={{ ...scene, objects: [world] }} object={world} onEdit={() => {}} disabled={false} />);
  fireEvent.change(await screen.findByLabelText("World prompt"), { target: { value: "A city at dusk" } });
  refuses(await screen.findByRole("button", { name: /^Generate · 8 credits/ }));
  expect(posts).toEqual([]);
});

const row = (index: number, tool: string, credits: number) => ({ kind: "operation", index, call: { tool, input: { id: "bench" } }, tool, objectId: "bench", objectName: "Bench",
  op: credits ? null : { type: "move", id: "bench", position: { x: 1, y: 0.25, z: 3 } }, changes: [], credits, free: !credits, ...(credits && { provider: "meshy" }) });

it.each(["bar", "overlay"] as const)("a request in the %s applies its free rows and says why the others are left out", async (variant) => {
  answers["/api/scenes/scene/commands/propose"] = { revision: 3, discarded: 0, rows: [row(0, "move", 0), row(1, "regenerate", 30)] };
  answers["/api/scenes/scene/commands/apply"] = { command: { id: "c1" }, summary: "", takeId: "t", takeName: "Take 2" };
  atZero(<CommandRail variant={variant} scene={scene} onGhosts={() => {}} onApplied={() => {}} />);
  const field = screen.getByLabelText("Command");
  fireEvent.change(field, { target: { value: "move the bench and make it again" } });
  fireEvent.submit(field.closest("form")!);
  const paid = await screen.findByLabelText("regenerate Bench") as HTMLInputElement;
  expect([paid.disabled, paid.checked]).toEqual([true, false]);
  expect(document.getElementById(paid.getAttribute("aria-describedby")!)!.textContent).toBe("Left out. No credits are left.");
  const apply = screen.getByRole("button", { name: /^Apply selected/ });
  // The free one alone: without it there is nothing to apply.
  fireEvent.click(screen.getByLabelText("move Bench"));
  expect(apply).toHaveProperty("disabled", true);
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  fireEvent.click(screen.getByLabelText("move Bench"));
  fireEvent.click(apply);
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1].body.calls).toEqual([{ tool: "move", input: { id: "bench" } }]);
  expect(posts[1].body.prices).toBeUndefined();
});

it("an Apply without an answer can still be sent again to find out, as the same request", async () => {
  answers["/api/scenes/scene/commands/propose"] = { revision: 3, discarded: 0, rows: [row(1, "regenerate", 30)] };
  answers["/api/scenes/scene/commands/apply"] = 503;
  const rail = (value: Empty | null) => <QueryClientProvider client={queryClient}><NoCredits.Provider value={value}><CommandRail variant="bar" scene={scene} onGhosts={() => {}} onApplied={() => {}} /></NoCredits.Provider></QueryClientProvider>;
  const view = render(rail(null)), field = screen.getByLabelText("Command");
  fireEvent.change(field, { target: { value: "make the bench again" } });
  fireEvent.submit(field.closest("form")!);
  fireEvent.click(await screen.findByRole("button", { name: /^Apply selected/ }));
  await screen.findByRole("alert");
  // It took the last credits.
  view.rerender(rail(empty));
  fireEvent.click(screen.getByRole("button", { name: /^Apply selected/ }));
  await waitFor(() => expect(posts).toHaveLength(3));
  expect(posts[2].body).toEqual(posts[1].body);
});
