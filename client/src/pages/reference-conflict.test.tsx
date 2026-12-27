// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { referenceConflicts } from "@shared/brief-reference-evidence";
import type { CitedEvidence, EvidenceConflict, EvidenceItem } from "@shared/project-evidence";
import { getQueryFn } from "@/lib/queryClient";
import { setDisplayUnits } from "@/lib/units";
import ReferenceConflictPage from "./reference-conflict";

const digest = (n: number) => String(n).padStart(64, "0"), day = (n: number) => `2026-12-${n}T12:00:00.000Z`;
const base = "/api/projects/p1/evidence";
/** Synthetic statements, each in a reference of its own. */
const cited = (n: number, metres: number, extra: Partial<EvidenceItem> = {}, over: Partial<CitedEvidence> = {}): CitedEvidence => {
  const locator = { kind: "pdf" as const, fileId: digest(n), page: n, region: { left: 0.4, top: 0.3, right: 0.6, bottom: 0.5 } };
  const item: EvidenceItem = { id: `evd_${n}`, sourceId: `src_${n}`, version: 1, text: `The opening is ${metres} wide`, status: "suggested", rationale: null, revision: 1, corrects: null, createdAt: day(10 + n), updatedAt: day(10 + n),
    decision: { locator, intent: { role: "dimension", axis: "width", metres, metresPerUnit: 1 }, outputIds: ["opening"], confidence: "unverified" }, ...extra };
  return { evidenceId: item.id, sourceId: item.sourceId, sourceName: `Plan ${n}.pdf`, version: item.version, digest: digest(n), locator, state: "not-confirmed", replacedBy: null, url: `/api/projects/p1/files/${digest(n)}`, item, ...over };
};
let all: CitedEvidence[], posts: { body: any; account: string | null }[];
/** Answers in place of the server; returning undefined lets it answer itself. */
let intercept: (path: string, method: string) => Response | undefined;
/** What happens to an answer that was stored: it arrives, or it does not. */
let loseAnswers: number;
const conflicts = (): EvidenceConflict[] => referenceConflicts(all.filter((one) => one.url).map(({ item }) => ({ ...item.decision, id: item.id, digest: "", draftRevision: 1, status: item.status })))
  .map(({ assertions, ...rest }) => ({ ...rest, evidence: assertions as [string, string] }));
const change = (id: string, now: Partial<EvidenceItem>, over: Partial<CitedEvidence> = {}) => {
  all = all.map((one) => (one.item.id === id ? { ...one, ...over, item: { ...one.item, revision: one.item.revision + 1, updatedAt: day(27), ...now } } : one));
};
const itemOf = (id: string) => all.find((one) => one.item.id === id)!.item;

beforeEach(() => {
  all = [cited(1, 2, { status: "confirmed", rationale: "Surveyed" }, { state: "current" }), cited(2, 2.2)];
  posts = []; loseAnswers = 0; intercept = () => undefined;
  window.history.replaceState(null, "", "/projects/p1/references/conflict/evd_2/evd_1");
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET", own = intercept(path, method);
    if (own) return own;
    if (path === "/api/auth/user") return Response.json({ id: "account-a" });
    if (path === "/api/projects") return Response.json([{ id: "p1", title: "Gallery study" }]);
    if (path === base) return Response.json({ results: [], more: false, conflicts: conflicts(), outdatedPins: [] });
    const one = all.find(({ item }) => path === `${base}/${item.id}/citation`);
    if (one) return Response.json(one);
    if (path !== `${base}/resolve`) return Response.json({ error: "Statement not found" }, { status: 404 });
    const body = JSON.parse(String(init.body)), keep = itemOf(body.keep), drop = itemOf(body.drop);
    posts.push({ body, account: new Headers(init.headers).get("X-Shown-Account") });
    const saved = keep.status === "confirmed" && drop.status === "dismissed" && drop.revision === body.baseRevisions.drop + 1 && drop.rationale === body.rationale;
    if (!saved) {
      if (keep.revision !== body.baseRevisions.keep || drop.revision !== body.baseRevisions.drop)
        return Response.json({ error: "This changed since you opened it. Reload and try again.", details: { keep: keep.revision, drop: drop.revision } }, { status: 409 });
      if (keep.status !== "confirmed") change(keep.id, { status: "confirmed", rationale: body.rationale });
      change(drop.id, { status: "dismissed", rationale: body.rationale });
    }
    if (loseAnswers-- > 0) throw new TypeError("Failed to fetch");
    return Response.json({ keep: itemOf(keep.id), drop: itemOf(drop.id) });
  }));
});
afterEach(() => { cleanup(); setDisplayUnits("metric"); focusManager.setFocused(undefined); vi.unstubAllGlobals(); });

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } })}><ReferenceConflictPage /></QueryClientProvider>);
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
/** Back from another tab: the pair is read again. */
const comeBack = () => act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
const reason = () => screen.getByLabelText("Reason (optional)") as HTMLInputElement;

it("shows both with source, version, place, who and state, in the order they were written, and saves nothing by itself", async () => {
  show();
  expect(await screen.findByRole("heading", { name: "How wide is “opening”?" })).toBeTruthy();
  const sides = screen.getAllByRole("group");
  expect(sides).toHaveLength(2);
  for (const words of ["2.00 m", "The opening is 2 wide", "Plan 1.pdf, version 1", "Width 2.00 m, written in metres · written down by you", "Confirmed by you", "Reason: Surveyed", "Page 1, 40% to 60% from the left"]) expect(sides[0].textContent).toContain(words);
  for (const words of ["2.20 m", "The opening is 2.2 wide", "Plan 2.pdf, version 1", "Not confirmed yet", "Page 2"]) expect(sides[1].textContent).toContain(words);
  expect(within(sides[1]).getByRole("button", { name: "View page 2 here" })).toBeTruthy();
  expect(within(sides[1]).getByRole("link", { name: "Open its reference" }).getAttribute("href")).toBe("/projects/p1/references/src_2?statement=evd_2");
  expect(screen.getByText("The other one is dismissed and kept in the history. The scene does not change.")).toBeTruthy();
  expect(await button("Keep 2.00 m")).toBeTruthy();
  expect(await button("Use 2.20 m")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Decide later" }).getAttribute("href")).toBe("/projects/p1/references");
  fireEvent.click(screen.getByRole("link", { name: "Decide later" }));
  expect(posts).toEqual([]);
});

it("sends one decision with both revisions and the reason, and says exactly what was done", async () => {
  show();
  await press("Use 2.20 m");
  const news = await screen.findByText("2.20 m from Plan 2.pdf is confirmed. 2.00 m is dismissed and kept in the history. The scene does not change.");
  await waitFor(() => expect(document.activeElement).toBe(news));
  expect(posts).toEqual([{ account: "account-a", body: { keep: "evd_2", drop: "evd_1", baseRevisions: { keep: 1, drop: 1 }, rationale: "Kept 2.20 m instead of 2.00 m" } }]);
  expect(screen.queryByRole("button", { name: /^(Keep|Use) / })).toBeNull();
  // The places do not change when the other one is confirmed.
  expect(screen.getAllByRole("group")[0].textContent).toMatch(/2\.00 m.*Dismissed by you/);
  // Opened again, the address says what was decided.
  cleanup();
  show();
  expect(await screen.findByText("This is decided: 2.20 m is confirmed, and 2.00 m is dismissed and kept in the history.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^(Keep|Use) / })).toBeNull();
});

it("finds a decision whose answer was lost, and repeats the same one when nothing could be read", async () => {
  loseAnswers = 1;
  show();
  await button("Keep 2.00 m");
  fireEvent.change(reason(), { target: { value: " Built like this " } });
  intercept = (path, method) => (posts.length === 1 && method === "GET" && path.startsWith(base) ? new Response("", { status: 503 }) : undefined);
  await press("Keep 2.00 m");
  await screen.findByText("The answer did not arrive, so it may be saved. Choose again: nothing is saved twice.");
  expect(reason().value).toBe(" Built like this ");
  loseAnswers = 1;
  await press("Keep 2.00 m");
  await screen.findByText(/2\.00 m from Plan 1\.pdf is confirmed/);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
  expect(posts[0].body.rationale).toBe("Built like this");
  expect(itemOf("evd_2").revision).toBe(2);
});

it("says that an earlier choice was saved when another one is made after its answer was lost", async () => {
  for (const second of ["Keep 2.00 m", "Use 2.20 m"]) {
    all = [cited(1, 2), cited(2, 2.2)]; posts = []; loseAnswers = 1;
    show();
    await button("Keep 2.00 m");
    fireEvent.change(reason(), { target: { value: "First reason" } });
    intercept = (path, method) => (posts.length === 1 && method === "GET" && path.startsWith(base) ? new Response("", { status: 503 }) : undefined);
    await press("Keep 2.00 m");
    await screen.findByText(/it may be saved/);
    fireEvent.change(reason(), { target: { value: "Second reason" } });
    await press(second);
    await screen.findByText(/^2\.00 m from Plan 1\.pdf is confirmed\. 2\.20 m is dismissed.*This is your earlier choice: it had been saved with the reason it had then/);
    expect(posts).toHaveLength(2);
    expect(screen.queryByText(/nothing was decided here|may be saved/)).toBeNull();
    expect(screen.getAllByRole("group")[1].textContent).toContain("Reason: First reason");
    cleanup();
  }
});

it("takes its success message back when the two are opened again elsewhere", async () => {
  show();
  await press("Use 2.20 m");
  await screen.findByText(/2\.20 m from Plan 2\.pdf is confirmed/);
  change("evd_2", { status: "suggested" });
  comeBack();
  await screen.findByText(/A dismissed statement counts for nothing/);
  change("evd_1", { status: "suggested" });
  comeBack();
  await button("Use 2.20 m");
  expect(screen.queryByText(/is confirmed\. 2\.00 m is dismissed/)).toBeNull();
});

it("says what each one is about, and what else goes with the one that is dismissed", async () => {
  all[0].item.decision.outputIds = ["opening", "door"];
  show();
  const use = await button("Use 2.20 m"), also = /2\.00 m is also the width of “door”\. If you choose 2\.20 m, that is dismissed too\./;
  expect(screen.getAllByRole("group").map((side) => /About [a-z, ]+/.exec(side.textContent!)![0])).toEqual([expect.stringContaining("About opening, door"), expect.stringContaining("About opening")]);
  const said = (one: HTMLElement) => one.getAttribute("aria-describedby")!.split(" ").map((part) => document.getElementById(part)!.textContent).join(" ");
  expect(said(use)).toMatch(also);
  expect(said(await button("Keep 2.00 m"))).not.toMatch(also);
  fireEvent.click(use);
  await screen.findByText(/2\.00 m is dismissed and kept in the history, also for “door”\./);
});

it("says that a confirmed size without its file still blocks others, and where to dismiss it", async () => {
  change("evd_1", {}, { url: null, state: "missing" });
  show();
  expect((await screen.findByText(/It is still confirmed, and until you dismiss it, no different size for the same thing can be confirmed/)).textContent).toContain("The file of Plan 1.pdf was deleted");
  expect(screen.queryByText(/does not count now/)).toBeNull();
  expect(screen.getByRole("link", { name: "Dismiss it on the page of its reference" }).getAttribute("href")).toBe("/projects/p1/references/src_1?statement=evd_1");
});

it("keeps the reason when the request never arrived, or this browser belongs to another account now", async () => {
  show();
  await button("Use 2.20 m");
  fireEvent.change(reason(), { target: { value: "The client asked" } });
  intercept = (path) => (path.endsWith("/resolve") ? new Response("", { status: 502 }) : undefined);
  await press("Use 2.20 m");
  await screen.findByText(/nothing is saved so far/);
  intercept = (path) => (path.endsWith("/resolve") ? Response.json({ error: "Signed in to another account" }, { status: 401 }) : undefined);
  await press("Use 2.20 m");
  await screen.findByText(/signed in to another account\. Nothing was saved/);
  expect(reason().value).toBe("The client asked");
});

it("decides nothing when one of them changed meanwhile, and shows what is there now", async () => {
  show();
  await button("Use 2.20 m");
  change("evd_1", { status: "suggested", rationale: "Not sure any more" });
  await press("Use 2.20 m");
  await screen.findByText("One of the two changed meanwhile, so nothing was decided here. Look at both again.");
  expect(screen.getAllByRole("group")[0].textContent).toContain("Not sure any more");
  // Now it can be decided about what is shown.
  await press("Use 2.20 m");
  await screen.findByText(/2\.20 m from Plan 2\.pdf is confirmed/);
  expect(posts[1].body.baseRevisions).toEqual({ keep: 1, drop: 2 });
});

it("says why there is nothing to choose any more", async () => {
  const cases: [() => void, RegExp][] = [
    [() => change("evd_2", { status: "dismissed" }), /This is decided: 2\.00 m is confirmed, and 2\.20 m is dismissed/],
    [() => change("evd_1", { status: "suggested" }), /A dismissed statement counts for nothing/],
    [() => change("evd_2", { status: "dismissed" }, { replacedBy: "evd_7", state: "corrected" }), /The statement “The opening is 2.2 wide” was corrected/],
    [() => change("evd_2", { status: "needs-review" }, { replacedBy: null, state: "superseded" }), /The file of Plan 2\.pdf was replaced/],
    [() => change("evd_2", { status: "suggested" }, { url: null, state: "missing" }), /The file of Plan 2\.pdf was deleted\. What was read in it does not count now/],
  ];
  show();
  await button("Use 2.20 m");
  for (const [happens, words] of cases) {
    happens();
    comeBack();
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^(Keep|Use) / })).toBeNull();
  }
  expect(screen.getByText("Its file was deleted, so the place cannot be shown.")).toBeTruthy();
  // Its reference was removed: the other statement stays.
  all = all.slice(0, 1);
  comeBack();
  expect(await screen.findByRole("heading", { name: "Nothing left to compare" })).toBeTruthy();
  expect(screen.getByText(/The opening is 2 wide/)).toBeTruthy();
  expect(posts).toEqual([]);
});

it("settles one of several pairs without calling the rest settled, and moves on to the next", async () => {
  all.push(cited(3, 2.1), cited(4, 9, { decision: { ...cited(4, 9).item.decision, outputIds: ["door"] } }));
  show();
  await screen.findByRole("heading", { name: "More sizes disagree with these · 2" });
  await press("Use 2.20 m");
  await screen.findByRole("heading", { name: "Not settled yet · 1" });
  expect(document.activeElement!.textContent).toContain("It is not settled yet: another size still disagrees, below.");
  expect(screen.getByText("Another statement still gives a different size. Settle one pair at a time.")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Width of “opening”: 2.20 m or 2.10 m" }));
  await waitFor(() => expect(window.location.pathname).toBe("/projects/p1/references/conflict/evd_2/evd_3"));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 })));
  await press("Keep 2.20 m");
  await screen.findByText(/2\.10 m is dismissed/);
  await waitFor(() => expect(screen.queryByRole("heading", { name: /Not settled|More sizes/ })).toBeNull());
});

it("leads to a third size that is confirmed already", async () => {
  all = [cited(1, 2), cited(2, 2.2), cited(3, 2.1, { status: "confirmed" })];
  intercept = (path) => (path.endsWith("/resolve") ? Response.json({ error: "This conflicts with a confirmed size. Dismiss or correct that one first.",
    details: [{ evidence: ["evd_3", "evd_2"], axis: "width", valuesMetres: [2.1, 2.2], outputs: ["opening"] }] }, { status: 409 }) : undefined);
  show();
  await press("Use 2.20 m");
  expect((await screen.findByRole("link", { name: "Compare 2.20 m with the confirmed size" })).getAttribute("href")).toBe("/projects/p1/references/conflict/evd_2/evd_3");
});

it("never offers a photo's size, and tells sizes apart that read the same in feet", async () => {
  const photo = cited(2, 2.0006);
  all[1] = { ...photo, item: { ...photo.item, decision: { ...photo.item.decision, locator: { kind: "image", fileId: digest(2), region: { left: 0, top: 0, right: 1, bottom: 1 } } } } };
  setDisplayUnits("imperial");
  show();
  const use = await button("Use 6' 6 3/4\" (2.0006 m)");
  expect(await button("Keep 6' 6 3/4\" (2.00 m)")).toBeTruthy();
  expect(use.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(use.getAttribute("aria-describedby")!)!.textContent).toContain("A photo has no scale");
  fireEvent.click(use);
  expect(posts).toEqual([]);
});

it("says when the two cannot be read, and shows another account nothing", async () => {
  intercept = (path) => (path.startsWith(base) ? new Response("", { status: 503 }) : undefined);
  show();
  await screen.findByText("The two statements could not be loaded. Nothing was changed.");
  intercept = () => undefined;
  await press("Try again");
  await button("Keep 2.00 m");
  cleanup();
  intercept = (path) => (path.startsWith(base) ? Response.json({ error: "Project not found" }, { status: 404 }) : undefined);
  show();
  expect(await screen.findByRole("heading", { name: "Statements not found" })).toBeTruthy();
});
