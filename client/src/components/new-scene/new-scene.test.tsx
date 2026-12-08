import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { NewSceneSheet, errorText, failedBreakdownId, openNewScene } from "./new-scene-sheet";

afterEach(() => {
  cleanup();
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
  brief: "INT. OPERA HOUSE. A circular stage under a ring truss.",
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
  const line = await screen.findByTestId("breakdown-price");
  expect(line.textContent).toContain("1 credits");
  expect(line.textContent).toContain("$0.02");
  expect(calls.some((c) => c.startsWith("POST /api/breakdowns"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Start breakdown" }));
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
it("keeps source attribution highlighted for keyboard focus and clears it on leaving the row", async () => {
  const phrase="circular stage", start=failed.brief.indexOf(phrase);
  const draft={...failed,id:"source-fixture",status:"draft",rows:[{element:"Stage",type:"set",quantity:1,size:{width:3,depth:2,height:1},material:"wood",sourcePhrase:phrase,source:{start,end:start+phrase.length},assumed:false}]};
  vi.stubGlobal("fetch",vi.fn(async (input:RequestInfo|URL) => new Response(JSON.stringify(String(input).includes("/price") ? price : String(input).endsWith("/api/breakdowns") ? draft : []),{headers:{"Content-Type":"application/json"}})));
  const client=new QueryClient({defaultOptions:{queries:{retry:false,queryFn:getQueryFn({on401:"throw"})}}});
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  act(() => openNewScene({projectId:"source-fixture",brief:failed.brief,startBreakdown:true}));
  const element=await screen.findByLabelText("Element 1"), row=element.closest("tr")!;
  fireEvent.focus(element);
  expect(within(screen.getByRole("region",{name:"Brief source"})).getByText(phrase).tagName).toBe("MARK");
  act(() => element.focus()); fireEvent.mouseLeave(row);
  expect(screen.getByRole("region",{name:"Brief source"}).querySelector("mark")?.textContent).toBe(phrase);
  fireEvent.blur(element,{relatedTarget:screen.getByLabelText("Performers")});
  expect(screen.getByRole("region",{name:"Brief source"}).querySelector("mark")).toBeNull();
});
