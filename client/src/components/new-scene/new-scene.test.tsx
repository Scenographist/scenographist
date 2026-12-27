import { renderRecording as render } from "./assistance-recording-fixture";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { NewSceneSheet, errorText, failedBreakdownId, openNewScene } from "./new-scene-sheet";

/** The review opens first and sends nothing; the paid reading is its own button, with its price. */
const readBrief = async () => {
  const read = await screen.findByRole("button", { name: "Read the brief · 1 credits" });
  await waitFor(() => expect(read).toHaveProperty("disabled", false));
  fireEvent.click(read);
};
/** The review is one step on; going there sends nothing. */
const toReview = () => fireEvent.click(screen.getByRole("button", { name: "Review brief · free" }));
const toBrief = () => { fireEvent.click(screen.getByRole("button", { name: "Back to the brief" })); return screen.findByLabelText("Brief"); };

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
const price = {
  state: "known",
  credits: 1,
  usd: 0.02,
  unit: "credits",
  minutes: 1,
  model: "@cf/meta/llama-3.1-8b-instruct",
  readsImages: false,
  imagesNote: null,
};
const failed = {
  id: "breakdown-1",
  projectId: "p1",
  sceneId: null,
  brief: "INT. OPERA HOUSE, NIGHT. A circular stage under a floating ring truss, with stepped platforms.",
  discipline: "stage",
  fixedDimensions: null,
  referenceKeys: [],
  header: { period: "", mood: "", palette: [], performerCount: 0 },
  rows: [],
  status: "failed",
  modelId: "@cf/meta/llama-3.1-8b-instruct",
  durationMs: 10,
  error: "Breakdown model is unavailable; retry the brief",
  quotedCredits: 1,
  createdAt: "",
  updatedAt: "",
};

it("reads the failed breakdown id and the message from an API error", () => {
  const message = `503: ${JSON.stringify({ error: "Model down", details: { breakdownId: "breakdown-9" } })}`;
  expect(failedBreakdownId(message)).toBe("breakdown-9");
  expect(errorText(message)).toBe("Model down");
  expect(failedBreakdownId("500: oops")).toBeNull();
  expect(errorText("plain")).toBe("plain");
});

it("shows the price before the call, then a failed state that retries the stored brief", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.startsWith("/api/breakdowns/price")) return Response.json(price);
      if (url === "/api/projects") return Response.json([{ id: "p1", title: "Opera" }]);
      if (url === "/api/breakdowns" && init?.method === "POST")
        return new Response(JSON.stringify({ error: failed.error, details: { breakdownId: failed.id } }), { status: 503 });
      if (url === `/api/breakdowns/${failed.id}/retry`)
        return Response.json({ ...failed, status: "working", error: null });
      if (url === `/api/breakdowns/${failed.id}`) return Response.json(failed);
      return new Response("not found", { status: 404 });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <NewSceneSheet />
    </QueryClientProvider>,
  );
  act(() => openNewScene({ projectId: "p1", brief: failed.brief }));
  toReview();
  const line = await screen.findByTestId("breakdown-price");
  expect(line.textContent).toContain("1 credits");
  expect(line.textContent).toContain("$0.02");
  expect(calls.some((c) => c.startsWith("POST /api/breakdowns"))).toBe(false);
  await readBrief();
  expect(await screen.findByTestId("breakdown-failed")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe(failed.error);
  fireEvent.click(screen.getByTestId("button-retry-breakdown"));
  await waitFor(() => expect(calls).toContain(`POST /api/breakdowns/${failed.id}/retry`));
  expect(await screen.findByText(/extracting scene elements/)).toBeTruthy();
});

it("rejects unsupported and oversized reference batches before uploading any file", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input); calls.push(path);
    return new Response(JSON.stringify(path.includes("/price") ? price : []), {headers:{"Content-Type":"application/json"}});
  }));
  const client = new QueryClient({defaultOptions:{queries:{retry:false,queryFn:getQueryFn({on401:"throw"})}}});
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({projectId:"upload-fixture"}));
  const field = screen.getByLabelText(/Reference images/);
  expect(field.getAttribute("accept")).toBe("image/png,image/jpeg,image/webp");
  fireEvent.change(field,{target:{files:[new File(["png"],"good.png",{type:"image/png"}),new File(["GIF89a"],"bad.gif",{type:"image/gif"})]}});
  expect((await screen.findByRole("alert")).textContent).toContain("PNG, JPEG or WebP");
  fireEvent.change(field,{target:{files:[new File([new Uint8Array(5*1024*1024+1)],"large.png",{type:"image/png"})]}});
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("at most 5 MB"));
  expect(calls.some(path => path.includes("/api/assets"))).toBe(false);
});
it("retains successful reference receipts when a later upload fails and retries only the missing image", async () => {
  const uploaded: string[] = [], submitted: unknown[] = [];
  let interrupted = true;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes("/price")) return Response.json(price);
    if (path === "/api/assets") {
      const name = (init?.body as File).name;
      uploaded.push(name);
      if (name === "second.png" && interrupted) {
        interrupted = false;
        throw new TypeError("Recorded interrupted upload");
      }
      return Response.json({ key: `users/fixture/assets/${name}` });
    }
    if (path === "/api/breakdowns" && init?.method === "POST") {
      submitted.push(JSON.parse(init.body as string));
      return Response.json({ ...failed, status: "draft" });
    }
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "p1", brief: failed.brief }));
  const first = new File(["png"], "first.png", { type: "image/png" });
  const second = new File(["png"], "second.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText(/Reference images/), { target: { files: [first, second] } });
  expect((await screen.findByRole("alert")).textContent).toContain("Recorded interrupted upload");
  expect(screen.getByLabelText(/Reference images/).closest("label")?.textContent).toContain("1/6");
  fireEvent.change(screen.getByLabelText(/Reference images/), { target: { files: [second] } });
  await waitFor(() => expect(screen.getByLabelText(/Reference images/).closest("label")?.textContent).toContain("2/6"));
  toReview();
  await readBrief();
  await waitFor(() => expect(submitted).toHaveLength(1));
  expect(submitted[0]).toMatchObject({ referenceKeys: ["users/fixture/assets/first.png", "users/fixture/assets/second.png"] });
  expect(uploaded).toEqual(["first.png", "second.png", "second.png"]);
});

it.each([{}, { key: "" }, { key: 42 }])("refuses a malformed reference receipt %j", async (receipt) => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => Response.json(
    String(input).includes("/price") ? price : String(input) === "/api/assets" ? receipt : [],
  )));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "receipt-fixture" }));
  fireEvent.change(screen.getByLabelText(/Reference images/), { target: { files: [new File(["png"], "first.png", { type: "image/png" })] } });
  expect((await screen.findByRole("alert")).textContent).toContain("missing asset receipt");
  expect(screen.getByLabelText(/Reference images/).closest("label")?.textContent).toContain("0/6");
});

it("keeps source attribution highlighted for keyboard focus and clears it on leaving the row", async () => {
  const phrase="circular stage", start=failed.brief.indexOf(phrase);
  const draft={...failed,id:"source-fixture",status:"draft",rows:[{element:"Stage",type:"set",quantity:1,size:{width:3,depth:2,height:1},material:"wood",sourcePhrase:phrase,source:{start,end:start+phrase.length},assumed:false}]};
  vi.stubGlobal("fetch",vi.fn(async (input:RequestInfo|URL) => new Response(JSON.stringify(String(input).includes("/price") ? price : String(input).endsWith("/api/breakdowns") ? draft : []),{headers:{"Content-Type":"application/json"}})));
  const client=new QueryClient({defaultOptions:{queries:{retry:false,queryFn:getQueryFn({on401:"throw"})}}});
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({projectId:"source-fixture",brief:failed.brief,startBreakdown:true}));
  await readBrief();
  const element=await screen.findByLabelText("Element 1"), row=element.closest("tr")!;
  fireEvent.focus(element);
  expect(within(screen.getByRole("region",{name:"Brief source"})).getByText(phrase).tagName).toBe("MARK");
  act(() => element.focus()); fireEvent.mouseLeave(row);
  expect(screen.getByRole("region",{name:"Brief source"}).querySelector("mark")?.textContent).toBe(phrase);
  fireEvent.blur(element,{relatedTarget:screen.getByLabelText("Performers")});
  expect(screen.getByRole("region",{name:"Brief source"}).querySelector("mark")).toBeNull();
});


it("requires a known price and offers recovery when the quote request fails", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/price")
    ? Response.json({ error: "Quote unavailable" }, { status: 503 })
    : Response.json([])));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "price-fixture", brief: failed.brief }));
  toReview();
  await waitFor(() => expect(client.getQueryState(["/api/breakdowns/price?references=0"])?.status).toBe("error"));
  // Without a price there is no paid button at all, and the free way is the main one.
  expect(screen.queryByRole("button", { name: /^Read the brief/ })).toBeNull();
  expect(screen.getByRole("button", { name: "List the parts yourself · free" })).toHaveProperty("disabled", false);
  expect(await screen.findByRole("button", { name: "Retry price" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("price");
  expect(screen.getByText("Estimate unavailable · price could not be read")).toBeTruthy();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(price)));
  fireEvent.click(screen.getByRole("button", { name: "Retry price" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Read the brief · 1 credits" })).toHaveProperty("disabled", false));
});

it("opens a fresh supplied brief while discarding the previous flow's delayed UI response", async () => {
  let finish!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => { finish = resolve; });
  const draft = (projectId: string) => ({ ...failed, id: projectId, projectId, status: "draft", rows: [{ element: projectId, type: "set", quantity: 1, size: { width: 3, depth: 2, height: 1 }, material: "wood", sourcePhrase: null, source: null, assumed: true }] });
  const submitted: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (url === "/api/breakdowns" && init?.method === "POST") {
      const { projectId } = JSON.parse(init.body as string);
      submitted.push(projectId);
      return projectId === "first-brief" ? first : Response.json(draft(projectId));
    }
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "first-brief", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await waitFor(() => expect(submitted).toContain("first-brief"));
  act(() => openNewScene({ projectId: "second-brief", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await act(async () => { finish(Response.json(draft("first-brief"))); await first; });
  await waitFor(() => expect(submitted).toEqual(["first-brief", "second-brief"]));
  expect(screen.getByLabelText("Element 1")).toHaveProperty("value", "second-brief");
});


it("records a create that lands after the sheet moved on, so its project restores it without a second call (#6)", async () => {
  const held: Record<string, (r: Response) => void> = {};
  const draft = (projectId: string) => ({ ...failed, id: `run-${projectId}`, projectId, status: "draft", rows: [{ element: `Row of ${projectId}`, type: "set", quantity: 1, size: { width: 3, depth: 2, height: 1 }, material: "wood", sourcePhrase: null, source: null, assumed: true }] });
  const creates: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (url === "/api/breakdowns" && init?.method === "POST") {
      const { projectId } = JSON.parse(init.body as string);
      creates.push(projectId);
      return new Promise<Response>((resolve) => { held[projectId] = resolve; });
    }
    const run = /\/api\/breakdowns\/run-(.+)$/.exec(url);
    if (run) return Response.json(draft(run[1]));
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  // A create for "late-run" is pending when the designer opens New scene again elsewhere.
  act(() => openNewScene({ projectId: "late-run", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await waitFor(() => expect(creates).toEqual(["late-run"]));
  act(() => openNewScene({ projectId: "elsewhere" }));
  await act(async () => { held["late-run"](Response.json(draft("late-run"))); });
  await waitFor(() => expect(sessionStorage.getItem("breakdown-draft:late-run")).toBe("run-late-run"));
  // Choosing that project restores the run; no second create.
  act(() => openNewScene({ projectId: "late-run" }));
  expect(await screen.findByLabelText("Element 1")).toHaveProperty("value", "Row of late-run");
  expect(creates).toEqual(["late-run"]);

  // A stale create never replaces a run a newer flow already recorded.
  act(() => openNewScene({ projectId: "kept-run", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await waitFor(() => expect(creates).toEqual(["late-run", "kept-run"]));
  act(() => openNewScene({ projectId: "elsewhere" }));
  sessionStorage.setItem("breakdown-draft:kept-run", "run-newer");
  await act(async () => { held["kept-run"](Response.json(draft("kept-run"))); });
  await new Promise((r) => setTimeout(r, 50));
  expect(sessionStorage.getItem("breakdown-draft:kept-run")).toBe("run-newer");
});

it("restores the latest failed run after closing and reopening the sheet", async () => {
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (url === "/api/breakdowns" && init?.method === "POST") return Response.json({ error: failed.error, details: { breakdownId: failed.id } }, { status: 503 });
    if (url.endsWith(failed.id)) { reads++; return Response.json(failed); }
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "failed-recovery", brief: failed.brief }));
  toReview();
  await readBrief();
  await screen.findByTestId("breakdown-failed");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  act(() => openNewScene({ projectId: "failed-recovery" }));
  await screen.findByTestId("button-retry-breakdown");
  expect(reads).toBe(2);
});


it("saves the latest cell edit before closing the sheet", async () => {
  const draft = { ...failed, status: "draft", rows: [{ element: "Stage", type: "set", quantity: 1, size: { width: 3, depth: 2, height: 1 }, material: "wood", sourcePhrase: null, source: null, assumed: true }] };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (init?.method === "PATCH") { writes.push(JSON.parse(init.body as string)); return Response.json(draft); }
    return Response.json(url.endsWith("/api/breakdowns") ? draft : []);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "close-edits", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  fireEvent.change(await screen.findByLabelText("Element 1"), { target: { value: "Edited stage" } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByLabelText("Element 1")).toBeNull());
  expect(writes).toMatchObject([{ rows: [{ element: "Edited stage" }] }]);
});


it("preserves a refused close save until the user corrects or explicitly discards it", async () => {
  const draft = { ...failed, status: "draft", rows: [{ element: "Stage", type: "set", quantity: 1, size: { width: 3, depth: 2, height: 1 }, material: "wood", sourcePhrase: null, source: null, assumed: true }] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (init?.method === "PATCH") return Response.json({ error: "Revision changed; reload" }, { status: 409 });
    return Response.json(url.endsWith("/api/breakdowns") ? draft : []);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "refused-close", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  fireEvent.change(await screen.findByLabelText("Element 1"), { target: { value: "Edited stage" } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Revision changed; reload");
  expect(screen.getByLabelText("Element 1")).toHaveProperty("value", "Edited stage");
  fireEvent.click(screen.getByRole("button", { name: "Discard unsaved edits and close" }));
  await waitFor(() => expect(screen.queryByLabelText("Element 1")).toBeNull());
});

it("a cached price offers no paid reading once it cannot be confirmed", async () => {
  const submitted: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json({ error: "Quote unavailable" }, { status: 503 });
    if (init?.method === "POST") submitted.push(url);
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  client.setQueryData(["/api/breakdowns/price?references=0"], price);
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "cached-price", brief: failed.brief, startBreakdown: true }));
  await screen.findByRole("button", { name: "Retry price" });
  expect(screen.queryByRole("button", { name: /^Read the brief/ })).toBeNull();
  expect(submitted).toEqual([]);
});

function renderSheet() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  return render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
}
const draftRow = (element: string, over: Record<string, unknown> = {}) => ({
  element, type: "set", quantity: 1, size: { width: 3, depth: 2, height: 1 }, material: "wood", sourcePhrase: null, source: null, assumed: true, ...over,
});

it("a short brief from the Scenes page is reviewed, and only the paid reading is off for its length", async () => {
  const posts: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posts.push(url);
    if (url.includes("/price")) return Response.json(price);
    return Response.json([]);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "short-brief", brief: "A stage with a ring truss.", startBreakdown: true }));
  const read = await screen.findByRole("button", { name: "Read the brief · 1 credits" });
  expect(read).toHaveProperty("disabled", true);
  expect(document.getElementById(read.getAttribute("aria-describedby")!)!.textContent).toBe("Too short to break down: 6 words, and at least 12 are needed.");
  // What did not pass is listed; what passed is not.
  const checks = screen.getByRole("list", { name: "Brief checks" }).textContent;
  expect(checks).toContain("Length · 6 words; at least 12 are needed");
  expect(checks).toContain("A sense of scale");
  expect(checks).not.toContain("Where it takes place");
  expect(screen.getByRole("button", { name: "List the parts yourself · free" })).toHaveProperty("disabled", false);
  await new Promise((r) => setTimeout(r, 20));
  expect(posts).toEqual([]);
  expect(await toBrief()).toHaveProperty("value", "A stage with a ring truss.");
});

it("shows a live word count, fills a sample, clears it and starts only a ready brief", async () => {
  const posts: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(url); return Response.json({ ...failed, status: "working", error: null }); }
    if (url.includes("/price")) return Response.json(price);
    return Response.json([]);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "word-count" }));
  const field = screen.getByLabelText("Brief");
  const help = screen.getByTestId("brief-readiness");
  expect(field.getAttribute("aria-describedby")).toBe(help.id);
  expect(help.textContent).toContain("0 words · 0 characters · at least 12 words");
  fireEvent.change(field, { target: { value: "One two three four five" } });
  expect(help.textContent).toContain("5 words · 23 characters · 7 more words needed");
  // Under the minimum the button is off, with the count as its description.
  toReview();
  await screen.findByTestId("breakdown-price");
  const start = () => screen.getByRole("button", { name: "Read the brief · 1 credits" });
  expect(start()).toHaveProperty("disabled", true);
  expect(document.getElementById(start().getAttribute("aria-describedby")!)!.textContent).toContain("5 words, and at least 12 are needed");
  fireEvent.click(start());
  expect(posts).toEqual([]);
  for (const [words, off] of [[11, true], [12, false]] as const) {
    fireEvent.change(await toBrief(), { target: { value: Array(words).fill("word").join(" ") } });
    toReview();
    await waitFor(() => expect(start(), `${words}`).toHaveProperty("disabled", off));
  }
  // Sample words fill an empty brief only: typed ones are never replaced.
  const again = await toBrief() as HTMLTextAreaElement;
  const use = screen.getByRole("button", { name: "Use sample text" });
  expect(use).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(again.value).toBe("");
  fireEvent.click(use);
  expect(again.value).toContain("INT. ORBITAL OPERA HOUSE");
  expect(document.activeElement).toBe(again);
  expect(screen.getByTestId("brief-readiness").textContent).toContain("ready to break down");
  toReview();
  await waitFor(() => expect(start()).toHaveProperty("disabled", false));
  // The second click of a double click on the button before it lands here on a phone: it pays for nothing.
  fireEvent.click(start(), { detail: 2 });
  expect(posts).toEqual([]);
  fireEvent.click(start());
  await waitFor(() => expect(posts).toEqual(["/api/breakdowns"]));
});

it("refuses a size that is not a length in bounds for both routes, while it is typed, and sends the typed one", async () => {
  const posts: { url: string; body: any }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push({ url, body: JSON.parse(String(init.body)) }); return Response.json({ ...failed, status: "working", error: null }); }
    if (url.includes("/price")) return Response.json(price);
    return Response.json([]);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "sizes", brief: failed.brief }));
  const on = screen.getByRole("button", { name: "Review brief · free" }), blank = screen.getByRole("button", { name: /^Start blank/ });
  const sample = screen.getByRole("button", { name: "Open the free sample" });
  fireEvent.change(screen.getByLabelText("Brief"), { target: { value: Array(12).fill("word").join(" ") } });
  await waitFor(() => expect(blank).toHaveProperty("disabled", false));
  const size = (axis: string) => screen.getByRole("textbox", { name: `Scene ${axis}` });
  // No blur in between: typing or pasting alone decides.
  for (const bad of ["-2", "0", "abc", "0.05", "10001"]) {
    fireEvent.change(size("width"), { target: { value: bad } });
    for (const button of [on, blank, sample]) { expect(button, bad).toHaveProperty("disabled", true); fireEvent.click(button); }
  }
  fireEvent.blur(size("width"));
  expect(size("width").getAttribute("aria-invalid")).toBe("true");
  expect(blank).toHaveProperty("disabled", true);
  expect(posts).toEqual([]);
  // Emptied, the size is not known, and that holds nothing up.
  fireEvent.change(size("width"), { target: { value: "" } });
  expect(blank).toHaveProperty("disabled", false);
  // One size of three is enough for a blank scene, not for a parts list: the review asks for the rest, right there.
  fireEvent.change(size("width"), { target: { value: "750 cm" } });
  fireEvent.click(on);
  const read = await screen.findByRole("button", { name: "Read the brief · 1 credits" });
  const manual = screen.getByRole("button", { name: "List the parts yourself · free" });
  for (const button of [read, manual]) {
    expect(button).toHaveProperty("disabled", true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toContain("Give all three room sizes to list parts");
    fireEvent.click(button);
  }
  expect(posts).toEqual([]);
  expect(size("width")).toHaveProperty("value", "7.5");
  fireEvent.change(size("depth"), { target: { value: "18" } });
  // The press is the person's choice of the size an empty field would give.
  fireEvent.click(screen.getByRole("button", { name: "Use 12.0 m" }));
  expect(size("height")).toHaveProperty("value", "12");
  expect(document.activeElement).toBe(size("height"));
  await readBrief();
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ url: "/api/breakdowns", body: { fixedDimensions: { width: 7.5, depth: 18, height: 12 } } });
});

it("lists the items of a server 'Brief is missing' error and keeps Edit brief and retry", async () => {
  const missing = "Brief is missing: a named place, objects to place";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (url === "/api/breakdowns" && init?.method === "POST")
      return Response.json({ error: missing, details: { breakdownId: "missing-run" } }, { status: 422 });
    if (url.endsWith("missing-run")) return Response.json({ ...failed, id: "missing-run", error: missing });
    return Response.json([]);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "missing-items", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await screen.findByTestId("breakdown-failed");
  const lists = await screen.findAllByRole("list", { name: "Missing from the brief" });
  expect(within(lists[0]).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["a named place", "objects to place"]);
  fireEvent.click(screen.getByRole("button", { name: "Edit brief and retry" }));
  expect(screen.getByLabelText("Brief")).toHaveProperty("value", failed.brief);
});

it("adds and deletes breakdown rows through the saved draft and numbers every source phrase", async () => {
  const p1 = "circular stage", p2 = "stepped platforms";
  const s1 = failed.brief.indexOf(p1), s2 = failed.brief.indexOf(p2);
  const draft = { ...failed, id: "rows-fixture", status: "draft", rows: [
    draftRow("Stage", { sourcePhrase: p1, source: { start: s1, end: s1 + p1.length }, assumed: false }),
    draftRow("Platforms", { sourcePhrase: p2, source: { start: s2, end: s2 + p2.length }, assumed: false }),
  ] };
  const writes: { rows: { element: string }[] }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (init?.method === "PATCH") { const body = JSON.parse(init.body as string); writes.push(body); return Response.json({ ...draft, rows: body.rows.map((r: object) => ({ ...r, source: null, assumed: true })) }); }
    return Response.json(url.endsWith("/api/breakdowns") ? draft : []);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "rows-fixture", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await screen.findByLabelText("Element 1");
  const source = screen.getByRole("region", { name: "Brief source" });
  expect(source.querySelector('[data-source-row="1"]')?.textContent).toBe(p1);
  expect(source.querySelector('[data-source-row="2"]')?.textContent).toBe(p2);
  expect(Array.from(source.querySelectorAll("sup")).map((s) => s.textContent)).toEqual(["1", "2"]);
  fireEvent.focus(screen.getByLabelText("Element 2"));
  expect(source.querySelector("mark")?.textContent).toBe(p2);
  expect(source.querySelector('[data-source-row="1"]')?.textContent).toBe(p1);

  expect(screen.getByText("2 elements")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "+ Add element" }));
  expect(screen.getByLabelText("Element 3")).toHaveProperty("value", "New element");
  expect(screen.getByText("3 elements")).toBeTruthy();
  await waitFor(() => expect(writes.at(-1)?.rows.map((r) => r.element)).toEqual(["Stage", "Platforms", "New element"]));

  await waitFor(() => expect(screen.getByRole("button", { name: "Delete element 1" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Delete element 1" }));
  await waitFor(() => expect(writes.at(-1)?.rows.map((r) => r.element)).toEqual(["Platforms", "New element"]));
  await waitFor(() => expect(screen.getByRole("button", { name: "Delete element 2" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Delete element 2" }));
  await waitFor(() => expect(writes.at(-1)?.rows.map((r) => r.element)).toEqual(["Platforms"]));
  await waitFor(() => expect(screen.queryByLabelText("Element 2")).toBeNull());
  expect(screen.getByRole("button", { name: "Delete element 1" })).toHaveProperty("disabled", true);
});

it("shows the server's plain refusal when the confirmed blockout's scene was deleted, and keeps focus on Draft blockout (#6)", async () => {
  const draft = { ...failed, id: "deleted-scene-fixture", status: "draft", discipline: "film", rows: [draftRow("Flats")] };
  const refusal = "This breakdown was already confirmed and its scene has since been deleted. It is not rebuilt; start a new breakdown from the brief.";
  const confirms: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (url.endsWith("/confirm")) {
      confirms.push(url);
      return Response.json({ error: refusal, correlationId: "synthetic-correlation" }, { status: 409 });
    }
    if (init?.method === "PATCH") return Response.json(draft);
    return Response.json(url.endsWith("/api/breakdowns") ? draft : []);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "deleted-scene-fixture", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await screen.findByLabelText("Element 1");
  fireEvent.click(screen.getByRole("button", { name: "Review confirmation" }));
  const button = await screen.findByRole("button", { name: /Draft blockout/ });
  button.focus();
  fireEvent.click(button);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(refusal);
  expect(alert.textContent).not.toMatch(/409|correlationId|\{/);
  expect(confirms).toHaveLength(1); // one confirm; nothing rebuilds
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  expect(document.activeElement).toBe(button);
  expect(screen.getByRole("button", { name: "Back to breakdown" })).toBeTruthy();
});

it("summarises unit types, discipline, dimensions and the header on Confirm", async () => {
  const draft = { ...failed, id: "confirm-fixture", status: "draft", discipline: "film",
    fixedDimensions: { width: 24, depth: 18, height: 12 },
    header: { period: "1920s", mood: "Smoky", palette: ["#112233", "#445566"], performerCount: 4 },
    rows: [draftRow("Flats", { quantity: 6 }), draftRow("Key light", { type: "light" }), draftRow("Crowd", { type: "people" })] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (init?.method === "PATCH") return Response.json(draft);
    return Response.json(url.endsWith("/api/breakdowns") ? draft : []);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "confirm-fixture", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await screen.findByLabelText("Element 1");
  fireEvent.click(screen.getByRole("button", { name: "Review confirmation" }));
  const summary = await screen.findByRole("list", { name: "Blockout summary" });
  expect(within(summary).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "6 set · 1 light · 1 people", "film", "fixed 24.0 m × 18.0 m × 12.0 m",
  ]);
  const header = screen.getByTestId("confirm-header");
  expect(header.textContent).toContain("1920s · Smoky");
  expect(header.textContent).toContain("Palette: #112233, #445566");
  expect(header.textContent).toContain("4 performers");
  expect(header.querySelector('[aria-hidden="true"] span')).toBeTruthy();
});

it("sends the stamp it reviewed, and an edit typed during a save does not refuse its own next save (#6)", async () => {
  // Like the Worker (#338): a PATCH or confirm whose expectedUpdatedAt is not
  // the stored stamp is refused with 409 draft_changed and writes nothing.
  let stored = { ...failed, status: "draft", updatedAt: "2026-12-10T10:00:00.000Z", rows: [{ element: "Stage", type: "set", quantity: 1, size: { width: 3, depth: 2, height: 1 }, material: "wood", sourcePhrase: null, source: null, assumed: true }] };
  const sent: { method: string; expected?: string; element?: string }[] = [];
  let hold: Promise<void> | null = null, release!: () => void;
  let tick = 1;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (init?.method === "PATCH" || url.endsWith("/confirm")) {
      sent.push({ method: init!.method!, expected: body.expectedUpdatedAt, element: body.rows?.[0]?.element });
      if (hold) await hold;
      if (body.expectedUpdatedAt !== stored.updatedAt)
        return Response.json({ error: "This draft changed after you reviewed it. Reload it to see the current rows; nothing was confirmed or saved.", details: { reason: "draft_changed" } }, { status: 409 });
      if (init?.method === "PATCH") {
        stored = { ...stored, rows: body.rows.map((r: object) => ({ ...r, source: null, assumed: true })), updatedAt: `2026-12-10T10:00:0${tick++}.000Z` };
        return Response.json(stored);
      }
      return Response.json({ id: "scene-1" });
    }
    return Response.json(url.endsWith("/api/breakdowns") ? stored : []);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "stamp", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  const element = await screen.findByLabelText("Element 1");
  // First save is held while the designer keeps typing.
  hold = new Promise((r) => { release = r; });
  fireEvent.change(element, { target: { value: "Stage A" } });
  await waitFor(() => expect(sent).toHaveLength(1), { timeout: 3000 });
  fireEvent.change(element, { target: { value: "Stage AB" } });
  hold = null; release();
  await waitFor(() => expect(sent).toHaveLength(2), { timeout: 3000 });
  expect(sent[0]).toMatchObject({ method: "PATCH", expected: "2026-12-10T10:00:00.000Z", element: "Stage A" });
  // The second save names the stamp of the sheet's own first save.
  expect(sent[1]).toMatchObject({ method: "PATCH", expected: "2026-12-10T10:00:01.000Z", element: "Stage AB" });
  await waitFor(() => expect(stored.rows[0].element).toBe("Stage AB"));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a paid run already made from the same words is offered after reopening, never repeated", async () => {
  const creates: string[] = [];
  const draft = { ...failed, id: "paid-run", projectId: "same-words", status: "draft", rows: [draftRow("Ring truss")] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/price")) return Response.json(price);
    if (url === "/api/breakdowns" && init?.method === "POST") { creates.push(url); return Response.json(draft); }
    return Response.json(url.endsWith("paid-run") ? draft : []);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "same-words", brief: failed.brief, startBreakdown: true }));
  await readBrief();
  await screen.findByLabelText("Element 1");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  act(() => openNewScene({ projectId: "same-words", brief: failed.brief, startBreakdown: true }));
  const open = await screen.findByRole("button", { name: "Open the parts list you started · free" });
  expect(screen.queryByRole("button", { name: /^Read the brief/ })).toBeNull();
  fireEvent.click(open);
  expect(await screen.findByLabelText("Element 1")).toHaveProperty("value", "Ring truss");
  expect(creates).toHaveLength(1);
});

/** The review with a price that comes when it is let go. */
async function latePrice(brief: string) {
  const posts: string[] = [];
  let answer = (_: Response) => {};
  const pending = new Promise<Response>((resolve) => { answer = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posts.push(url);
    if (url.includes("/price")) return pending;
    return Response.json([]);
  }));
  renderSheet();
  act(() => openNewScene({ projectId: "late-price", brief, startBreakdown: true }));
  await screen.findByText("Estimate · calculating…");
  return { posts, arrive: async () => { await act(async () => answer(Response.json(price))); await screen.findByTestId("breakdown-price"); } };
}
const labels = (testId: string) => within(screen.getByTestId(testId)).getAllByRole("button").map((one) => one.textContent);

it("a price that comes late never puts the paid button where a free one was", async () => {
  const { posts, arrive } = await latePrice(failed.brief);
  // Held, not lent to another action; the free way is beside it.
  expect(labels("review-actions")).toEqual(["Start blank · free", "Checking…"]);
  expect(screen.getByRole("button", { name: "Checking…" })).toHaveProperty("disabled", true);
  const manual = screen.getByRole("button", { name: "List the parts yourself · free" });
  await waitFor(() => expect(manual).toHaveProperty("disabled", false));
  await arrive();
  expect(labels("review-actions")).toEqual(["Start blank · free", "Read the brief · 1 credits"]);
  expect(screen.getByRole("button", { name: "List the parts yourself · free" })).toBe(manual);
  expect(posts).toEqual([]);
});

it("where a free button is the main one already, a late paid button comes below them all, and the words name both readings", async () => {
  const { posts, arrive } = await latePrice("Bench | prop | 2 | 1.8m x 0.4m x 0.4m | oak\nTall screen | set | 1 | 4m x 0.1m x 3m | painted canvas");
  const free = () => screen.getByTestId("review-actions").parentElement!;
  const before = within(free()).getAllByRole("button");
  await arrive();
  // The very same buttons in the same order, and the paid one after them.
  expect(within(free()).getAllByRole("button")).toEqual(before);
  const paid = screen.getByRole("button", { name: "Read the brief · 1 credits" });
  expect(free().compareDocumentPosition(paid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("rowheader", { name: "Your words" }).closest("tr")!.textContent)
    .toContain("Read line by line, without AI, only if you press Read the listed sizes; by a model only if you press Read the brief.");
  expect(posts).toEqual([]);
});
