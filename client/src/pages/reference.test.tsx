// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import type { ProjectFile } from "@shared/files";
import type { EvidenceApproval, EvidenceItem, EvidenceSourceDetail } from "@shared/project-evidence";
import ReferencePage from "./reference";

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
/** The PDF viewer has its own tests. Here it says what it was given and gives back a mark. */
vi.mock("@/components/references/pdf-page", () => ({
  PdfPage: ({ url, page, region, onMark, onTake, onPages }: { url: string; page: number; region?: object; onMark?: (region: object, page: number) => void; onTake?: (taken: object) => void; onPages?: (count: number) => void }) => <div data-testid="pdf">
    <span>{`${url} page ${page} ${JSON.stringify(region ?? null)}`}</span><button onClick={() => onPages?.(3)}>open</button>
    {onMark && <button onClick={() => onMark({ left: 0.1, top: 0.2, right: 0.5, bottom: 0.6 }, 2)}>drag</button>}
    {onTake && [["2.00", "m"], ["", ""]].map(([size, unit]) => <button key={unit} onClick={() => onTake({ size, unit, written: "2.00 m", page: 2, text: `Opening ${size}`, region: { left: 0.4, top: 0.3, right: 0.6, bottom: 0.5 } })}>{`take ${size}`.trim()}</button>)}</div>,
}));

const digest = (n: number) => String(n).padStart(64, "0"), at = "2026-12-20T00:00:00.000Z";
const place = (n: number, page = 1) => ({ kind: "pdf" as const, fileId: digest(n), page, region: { left: 0.4, top: 0.3, right: 0.6, bottom: 0.5 } });
const width = (metres: number, metresPerUnit: number | null = 1) => ({ role: "dimension" as const, axis: "width" as const, metres, metresPerUnit });
const item = (id: string, extra: Partial<EvidenceItem> = {}, intent: EvidenceItem["decision"]["intent"] = width(2)): EvidenceItem => ({
  id, sourceId: "src_1", version: 1, text: `Statement ${id}`, decision: { locator: place(1), intent, outputIds: ["opening"], confidence: "unverified" }, status: "suggested",
  rationale: null, revision: 1, corrects: null, createdAt: at, updatedAt: at, ...extra,
});

// Synthetic server with the rules of worker/services/project-evidence.ts that the page leans on.
let source: EvidenceSourceDetail, files: ProjectFile[], posts: { path: string; method: string; body: any; account: string | null }[], done: Map<string, EvidenceItem>;
/** Answers in place of the server; returning undefined lets it answer itself. */
let intercept: (path: string, method: string) => Response | undefined;
/** The change is stored and its answer never arrives. */
let loseAnswers: number;
const file = (n: number, extra: Partial<ProjectFile> = {}): ProjectFile => ({ id: digest(n), projectId: "p1", name: `Plan ${n}.pdf`, contentType: "application/pdf", size: 2048, createdAt: at, url: `/api/projects/p1/files/${digest(n)}`, status: "ready", ...extra });
const replaceFile = (n: number) => {
  source.items = source.items.map((one) => (one.status === "dismissed" ? one : { ...one, status: "needs-review", revision: one.revision + 1 }));
  files.push(file(n));
  source = { ...source, version: source.version + 1, fileId: digest(n), url: file(n).url, versions: [{ version: source.version + 1, fileId: digest(n), createdAt: at }, ...source.versions] };
};
const changed = (details: object) => Response.json({ error: "This changed since you opened it. Reload and try again.", details }, { status: 409 });

beforeEach(() => {
  files = [file(1)]; posts = []; done = new Map(); loseAnswers = 0; intercept = () => undefined;
  source = { id: "src_1", name: "Plan A-101.pdf", version: 1, fileId: digest(1), state: "ready", url: file(1).url, thumbnailUrl: null, createdAt: at, updatedAt: at, needsReview: 0,
    versions: [{ version: 1, fileId: digest(1), createdAt: at }], approvals: [], items: [] };
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/projects/p1/references/src_1");
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://reference.test"), path = url.pathname, method = init.method ?? "GET";
    const own = intercept(path + url.search, method);
    if (own) return own;
    if (path === "/api/auth/user") return Response.json({ id: "account-a" });
    if (path === "/api/projects") return Response.json([{ id: "p1", title: "Gallery study" }]);
    if (path === "/api/projects/p1/files") return Response.json(files);
    if (path.endsWith("/evidence") && method === "GET") return Response.json({ results: [], more: false, conflicts: [], outdatedPins: [] });
    if (path.endsWith("/sources/src_1") && method === "GET") return Response.json(source);
    if (method === "GET") return Response.json({ error: "Not found" }, { status: 404 });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    posts.push({ path, method, body, account: new Headers(init.headers).get("X-Shown-Account") });
    let answer: Response;
    const one = /evidence\/(evd_\w+)\/(review|correct)$/.exec(path), was = source.items.find((entry) => entry.id === one?.[1]);
    if (path.endsWith("/approvals")) {
      const { expiresAt, note, ...use } = body;
      source = { ...source, approvals: [{ ...use, expiresAt, note: note ?? null, createdAt: new Date().toISOString(), current: true } as EvidenceApproval, ...source.approvals.map((entry) => ({ ...entry, current: false }))] };
      answer = Response.json(source, { status: 201 });
    } else if (method === "DELETE") {
      if (path.includes("/files/")) source = { ...source, state: "missing", url: null };
      answer = new Response(null, { status: 204 });
    } else if (one?.[2] === "review") {
      if (was!.revision !== body.baseRevision || source.version !== body.version) return changed({ revision: was!.revision, version: source.version });
      const next = { ...was!, status: body.decision === "confirm" ? "confirmed" as const : "dismissed" as const, rationale: body.rationale, revision: was!.revision + 1 };
      source.items = source.items.map((entry) => (entry === was ? next : entry));
      answer = Response.json(next);
    } else {
      const again = done.get(body.operationId);
      if (!again) {
        if (source.version !== body.version || (was && was.revision !== body.baseRevision)) return changed({ version: source.version });
        const saved = item(`evd_${done.size + 50}`, { text: body.text, decision: body.decision, version: body.version, corrects: was?.id ?? null, ...(was ? { status: "confirmed", rationale: body.rationale } : {}) });
        done.set(body.operationId, saved);
        source.items = [saved, ...source.items.map((entry) => (entry === was ? { ...entry, status: "dismissed" as const, revision: entry.revision + 1 } : entry))];
      }
      answer = Response.json(done.get(body.operationId), { status: again ? 200 : 201 });
    }
    if (loseAnswers-- > 0) throw new TypeError("Failed to fetch");
    return answer;
  }));
});
afterEach(() => { cleanup(); focusManager.setFocused(undefined); vi.unstubAllGlobals(); });

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } })}><ReferencePage /></QueryClientProvider>);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const box = (label: string | RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
const row = (id: string) => within(screen.getByTestId(`statement-${id}`));
/** Back from another tab: the reference is read again. */
const comeBack = () => act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
const writeOpening = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "+ New statement" }));
  for (const [side, value] of [["Left, %", "40"], ["Right, %", "60"], ["Top, %", "33"], ["Bottom, %", "47.5"]]) type(side, value);
  type("What it says", "The opening is 2000 wide");
  fireEvent.click(screen.getByRole("radio", { name: "Size" }));
  type("Which size", "width");
  type("Size as written", "2000");
  type("Unit written on the drawing", "mm");
  type(/What it is about/, "Display wall, opening");
};

it("shows the statement chosen in the library, with its place, state and reason", async () => {
  source.items = [item("evd_1"), item("evd_2", { status: "confirmed", rationale: "Measured on site", decision: { ...item("x").decision, locator: place(1, 3) } })];
  window.history.replaceState(null, "", "/projects/p1/references/src_1?statement=evd_2");
  show();
  expect((await screen.findByTestId("pdf")).textContent).toContain(`${source.url} page 3 {"left":0.4`);
  const text = screen.getByTestId("statement-evd_2").textContent;
  for (const words of ["Width 2.00 m, written in metres", "about opening", "Confirmed by you", "Page 3, 40% to 60% from the left, 30% to 50% from the top", "Reason: Measured on site"]) expect(text).toContain(words);
  fireEvent.click(row("evd_1").getAllByRole("button")[0]);
  expect(screen.getByTestId("pdf").textContent).toContain("page 1 ");
  expect(screen.getByText(/Nothing is sent by recording this\./)).toBeTruthy();
});

it("writes a statement by typed percentages, and repeats a lost answer with the same operation id", async () => {
  loseAnswers = 1;
  show();
  await writeOpening();
  expect(screen.getByTestId("pdf").textContent).toContain('{"left":0.4,"top":0.33,"right":0.6,"bottom":0.475}');
  expect(screen.getByText("That is 2.00 m.")).toBeTruthy();
  press("Save as a suggestion");
  await screen.findByText("The answer has not arrived. Press Try again: nothing is saved twice.");
  // Another visit of the same tab still has the words and the same operation.
  cleanup();
  show();
  await screen.findByRole("button", { name: "Try again" });
  expect(box("What it says")).toBe("The opening is 2000 wide");
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  press("Try again");
  const news = await screen.findByText("Saved as a suggestion. It is not confirmed yet.");
  await waitFor(() => expect(document.activeElement).toBe(news));
  expect(posts[0].body).toEqual(posts[1].body);
  expect(posts[0]).toMatchObject({ account: "account-a", body: { sourceId: "src_1", version: 1, text: "The opening is 2000 wide", decision: {
    locator: { kind: "pdf", fileId: digest(1), page: 1, region: { left: 0.4, top: 0.33, right: 0.6, bottom: 0.475 } },
    intent: { role: "dimension", axis: "width", metres: 2, metresPerUnit: 0.001 }, outputIds: ["display-wall", "opening"], confidence: "unverified" } } });
  expect(source.items).toHaveLength(1);
  expect(window.sessionStorage.length).toBe(0);
});

it("says everything that is missing, and takes a dragged place with its page", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "+ New statement" }));
  press("Save as a suggestion");
  for (const words of [/Mark the place: drag over it, or type four percentages/, "Write what it says.", "Choose a size, a colour or context.", "Name what it is about."]) expect(screen.getByText(words)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText("Left, %"));
  press("drag");
  expect([box("Page"), box("Left, %"), box("Right, %"), box("Top, %"), box("Bottom, %")]).toEqual(["2", "10", "50", "20", "60"]);
  press("open");
  type("Page", "9");
  expect(screen.getByText("This PDF has 3 pages.")).toBeTruthy();
  type(/What it is about/, "壁");
  expect(screen.getByText(/“壁” cannot be kept as a name/)).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Size" }));
  type("Unit written on the drawing", "m");
  type("Size as written", "2,00");
  expect(screen.getByText(/with a point and no comma/)).toBeTruthy();
  expect(posts).toEqual([]);
});

it("fills the new statement from a picked size, and leaves the rest to the person", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "take 2.00" }));
  const news = screen.getByText("The line from page 2 is in the form. Say which size it is and what it is about, then save it.");
  expect(document.activeElement).toBe(news);
  expect([box("Page"), box("Left, %"), box("Bottom, %"), box("What it says"), box("Size as written"), box("Unit written on the drawing"), box("Which size"), box(/What it is about/)])
    .toEqual(["2", "40", "50", "Opening 2.00", "2.00", "m", "", ""]);
  // Picking saves nothing, and what the line does not say is still asked for.
  press("Save as a suggestion");
  expect(screen.getByText("Choose which size it is.")).toBeTruthy();
  expect(screen.getByText("Name what it is about.")).toBeTruthy();
  expect(posts).toEqual([]);
  type("Which size", "width");
  type(/What it is about/, "opening");
  press("Save as a suggestion");
  await screen.findByText("Saved as a suggestion. It is not confirmed yet.");
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toMatchObject({ text: "Opening 2.00", decision: { locator: { page: 2 }, intent: { axis: "width", metres: 2, metresPerUnit: 1 }, confidence: "unverified" } });
});

it("asks before a picked size takes the place of what is in the form, also when the form is closed", async () => {
  source.items = [item("evd_1")];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "+ New statement" }));
  type("What it says", "My own words");
  type(/What it is about/, "wall");
  fireEvent.click(row("evd_1").getAllByRole("button")[0]);
  press("take 2.00");
  press("Keep what is there");
  press("Continue the new statement");
  expect([box("What it says"), box(/What it is about/)]).toEqual(["My own words", "wall"]);
  press("take");
  press("Replace it");
  expect(screen.getByText(/Its number can be read in two ways, so type the size\. It writes no unit with this size, so choose one\./)).toBeTruthy();
  expect([box("What it says"), box("Size as written"), box("Unit written on the drawing"), box(/What it is about/)]).toEqual(["Opening ", "", "", ""]);
});

it("keeps a name typed before a size is picked, and does not ask when nothing goes", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "+ New statement" }));
  type(/What it is about/, "opening");
  press("take 2.00");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect([box("Size as written"), box(/What it is about/)]).toEqual(["2.00", "opening"]);
});

it("asks for another look when the file was replaced while it asked", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "+ New statement" }));
  type("What it says", "My own words");
  press("take 2.00");
  replaceFile(2);
  comeBack();
  await screen.findByText(/marked in an earlier version/);
  press("Replace it");
  expect(screen.getByText("This place was marked in an earlier version. Look at version 2 first.", { exact: false })).toBeTruthy();
  press("Save as a suggestion");
  expect(posts).toEqual([]);
});

it("does not touch a statement whose answer has not arrived", async () => {
  loseAnswers = 1;
  show();
  await writeOpening();
  press("Save as a suggestion");
  await screen.findByRole("button", { name: "Try again" });
  press("take 2.00");
  expect(screen.getByText("The picked line was not taken over. Finish this statement first.")).toBeTruthy();
  expect(box("What it says")).toBe("The opening is 2000 wide");
  press("Try again");
  await screen.findByText("Saved as a suggestion. It is not confirmed yet.");
  expect(posts[1].body).toEqual(posts[0].body);
});

it("keeps the words when the file is replaced meanwhile, and asks for another look at the place", async () => {
  show();
  await writeOpening();
  replaceFile(2);
  press("Save as a suggestion");
  await screen.findByText(/Version 2 replaced the file while you were writing/);
  expect(box("What it says")).toBe("The opening is 2000 wide");
  await waitFor(() => expect(screen.getByTestId("pdf").textContent).toContain(digest(2)));
  press("Save as a suggestion");
  expect(screen.getByText("Look at the place in version 2 first.")).toBeTruthy();
  expect(posts).toHaveLength(1);
  press("The place is right");
  press("Save as a suggestion");
  await screen.findByText("Saved as a suggestion. It is not confirmed yet.");
  expect(posts[1].body).toMatchObject({ version: 2, decision: { locator: { fileId: digest(2) } } });
  expect(posts[1].body.operationId).not.toBe(posts[0].body.operationId);
});

it("offers only what the server would accept, and says why", async () => {
  source.items = [item("evd_1", {}, width(2, null)), item("evd_2", { decision: { ...item("x").decision, locator: { kind: "image", fileId: digest(1), region: place(1).region } } }), item("evd_3", { status: "confirmed" }), item("evd_4", {}, { role: "context", description: "Exit rule" })];
  replaceFile(2);
  source.items[0] = { ...source.items[0], version: 2, status: "suggested" };
  show();
  await screen.findByTestId("statement-evd_1");
  const can = (id: string) => row(id).getAllByRole("button").slice(1).map((button) => button.textContent);
  expect([can("evd_1"), can("evd_2"), can("evd_3"), can("evd_4")]).toEqual([["Correct", "Dismiss"], ["Correct", "Dismiss"], ["Correct", "Dismiss"], ["Confirm", "Correct", "Dismiss"]]);
  expect(row("evd_1").getByText(/No unit was written with this size/)).toBeTruthy();
  expect(row("evd_2").getByText(/A photo has no scale/)).toBeTruthy();
  expect(row("evd_3").getByText(/The file was replaced, so this size cannot be confirmed as it is/)).toBeTruthy();
  // Context may be confirmed again after a look at the same place in the new file.
  fireEvent.click(row("evd_4").getByRole("button", { name: /^Confirm/ }));
  expect(screen.getByText(/The original shows the same place in version 2/)).toBeTruthy();
  expect(screen.getByTestId("pdf").textContent).toContain(digest(2));
});

it("finds out what a lost confirmation did, and keeps the reason when another tab was first", async () => {
  source.items = [item("evd_1"), item("evd_2")];
  loseAnswers = 1;
  show();
  fireEvent.click(within(await screen.findByTestId("statement-evd_1")).getByRole("button", { name: /^Confirm/ }));
  type("How you know it is right", "Measured on site");
  press("Confirm");
  await screen.findByText("Confirmed by you.");
  expect(posts).toHaveLength(1);

  fireEvent.click(row("evd_2").getByRole("button", { name: /^Dismiss/ }));
  type("Why you dismiss it", "Wrong wall");
  source.items = source.items.map((one) => (one.id === "evd_2" ? { ...one, status: "confirmed", rationale: "Checked", revision: 2 } : one));
  press("Dismiss");
  await screen.findByText(/This changed in another tab\. It says now: Confirmed by you/);
  expect(box("Why you dismiss it")).toBe("Wrong wall");
  press("Dismiss");
  await screen.findByText("Dismissed. It stays in the history.");
  expect(source.items.find((one) => one.id === "evd_2")).toMatchObject({ status: "dismissed", rationale: "Wrong wall", revision: 3 });
});

it("carries a correction over to the statement that another tab made meanwhile", async () => {
  source.items = [item("evd_1", { status: "confirmed" })];
  show();
  fireEvent.click(within(await screen.findByTestId("statement-evd_1")).getByRole("button", { name: /^Correct/ }));
  expect(box("Size as written")).toBe("2");
  type("What it says", "It is 1.90 m");
  type("Why you are correcting it", "New survey");
  source.items = [item("evd_9", { text: "It is 1.95 m", status: "confirmed", corrects: "evd_1" }), { ...source.items[0], status: "dismissed", revision: 2 }];
  press("Save the correction");
  await screen.findByText(/This statement was corrected in another tab\. It now says “It is 1\.95 m”/);
  press("Correct that one with my words");
  expect(box("What it says")).toBe("It is 1.90 m");
  press("Save the correction");
  await screen.findByText("The correction is saved as confirmed by you.", { selector: "[role=status]" });
  expect(posts[1]).toMatchObject({ path: "/api/projects/p1/evidence/evd_9/correct", body: { rationale: "New survey", decision: { confidence: "designer-attested" } } });
});

it("leads back to words whose statement was changed elsewhere while the form was closed", async () => {
  source.items = [item("evd_1", { status: "confirmed" }), item("evd_2")];
  show();
  fireEvent.click(within(await screen.findByTestId("statement-evd_1")).getByRole("button", { name: /^Correct/ }));
  type("What it says", "It is 1.90 m");
  type("Why you are correcting it", "New survey");
  fireEvent.click(row("evd_2").getByRole("button", { name: /^Confirm/ }));
  type("How you know it is right", "Measured on site");
  fireEvent.click(row("evd_2").getAllByRole("button")[0]);
  // Both can still be reached from their own rows.
  expect(screen.queryByRole("button", { name: /your (correction|reason)/ })).toBeNull();
  source.items = [item("evd_9", { text: "It is 1.95 m", status: "confirmed", corrects: "evd_1" }), { ...source.items[0], status: "dismissed", revision: 2 }, { ...source.items[1], status: "confirmed", revision: 2 }];
  comeBack();
  fireEvent.click(await screen.findByRole("button", { name: "Open your reason" }));
  expect(box("How you know it is right")).toBe("Measured on site");
  press("Cancel");
  expect(document.activeElement).not.toBe(document.body);
  press("Continue your correction");
  expect(box("What it says")).toBe("It is 1.90 m");
  press("Save the correction");
  fireEvent.click(await screen.findByRole("button", { name: "Correct that one with my words" }));
  press("Save the correction");
  await screen.findByText("The correction is saved as confirmed by you.", { selector: "[role=status]" });
  expect(posts.at(-1)).toMatchObject({ path: "/api/projects/p1/evidence/evd_9/correct", body: { text: "It is 1.90 m", rationale: "New survey" } });
  expect(window.sessionStorage.length).toBe(0);
});

it("keeps waiting for a lost answer when the next try is refused for being one too many", async () => {
  loseAnswers = 1;
  show();
  await writeOpening();
  press("Save as a suggestion");
  await screen.findByRole("button", { name: "Try again" });
  intercept = (_, method) => method === "POST" ? Response.json({ error: "Too many requests" }, { status: 429 }) : undefined;
  press("Try again");
  await screen.findByText("Too many requests");
  expect(screen.getByLabelText("What it says").closest("fieldset")!.disabled).toBe(true);
  intercept = () => undefined;
  press("Try again");
  await screen.findByText("Saved as a suggestion. It is not confirmed yet.");
  expect(source.items).toHaveLength(1);
  expect(posts[1].body).toEqual(posts[0].body);
});

it("keeps the keyboard focus when Enter in a field is refused", async () => {
  source.items = [item("evd_1")];
  let answer: (() => void) | undefined;
  const plain = fetch, refused = () => Response.json({ error: "Refused" }, { status: 409 });
  vi.stubGlobal("fetch", vi.fn((input: string, init?: RequestInit) => init?.method === "POST" ? new Promise<Response>((give) => { answer = () => give(refused()); }) : plain(input, init)));
  show();
  fireEvent.click(within(await screen.findByTestId("statement-evd_1")).getByRole("button", { name: /^Confirm/ }));
  type("How you know it is right", "Measured");
  const reason = screen.getByLabelText("How you know it is right") as HTMLInputElement;
  reason.focus();
  fireEvent.submit(reason.form!);
  // A disabled field would lose the focus in a browser; jsdom leaves it there.
  expect([reason.disabled, reason.readOnly]).toEqual([false, true]);
  await waitFor(() => expect(answer).toBeTruthy());
  answer!();
  await screen.findByText("Refused");
  expect(document.activeElement).toBe(reason);
  press("Cancel");

  fireEvent.click(row("evd_1").getByRole("button", { name: /^Correct/ }));
  type("Why you are correcting it", "New survey");
  screen.getByLabelText("Why you are correcting it").focus();
  fireEvent.submit(screen.getByTestId("statement-form"));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Saving…" }));
  await act(async () => {});
  answer!();
  await screen.findByText("Refused");
  press("Cancel");

  press("Record a use");
  type("What for", "handoff");
  type("Who will see it", "Builder");
  type("At which venue", "Gallery A");
  screen.getByLabelText("At which venue").focus();
  fireEvent.submit(screen.getByRole("form", { name: "Record a use" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Recording…" }));
});

it("picks and unpicks an object whose name holds a comma as one name", async () => {
  intercept = (path) => path.endsWith("/scenes") ? Response.json([{ objects: [{ name: "Wall, north" }, { name: " Plinth " }] }]) : undefined;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "+ New statement" }));
  press("Names from my scenes");
  fireEvent.click(await screen.findByRole("button", { name: "Wall north", pressed: false }));
  press("Plinth");
  expect(box(/What it is about/)).toBe("Wall north, Plinth");
  fireEvent.click(screen.getByRole("button", { name: "Wall north", pressed: true }));
  expect(box(/What it is about/)).toBe("Plinth");
});

it("says what the search can and cannot find once there are too many statements to show", async () => {
  source.items = Array.from({ length: 200 }, (_, n) => item(`evd_${n}`));
  show();
  expect(await screen.findByText(/Search in Knowledge finds others that were read in the version in use\. Others that need another check, and dismissed ones, cannot be shown yet\./)).toBeTruthy();
});

it("names the size that disagrees, also in another reference", async () => {
  source.items = [item("evd_1")];
  intercept = (path) => path.endsWith("/review") ? Response.json({ error: "This conflicts with a confirmed size. Dismiss or correct that one first.", details: [{ evidence: ["evd_7", "evd_1"], axis: "width", valuesMetres: [2.2, 2], outputs: ["opening"] }] }, { status: 409 })
    : path.endsWith("/evd_7/citation") ? Response.json({ sourceId: "src_7", sourceName: "Client note.pdf" }) : undefined;
  show();
  fireEvent.click(within(await screen.findByTestId("statement-evd_1")).getByRole("button", { name: /^Confirm/ }));
  type("How you know it is right", "Measured");
  press("Confirm");
  expect((await screen.findByRole("link", { name: "Client note.pdf" })).getAttribute("href")).toBe("/projects/p1/references/src_7?statement=evd_7");
  expect(screen.getByText(/The sizes are 2\.20 m and 2\.00 m/)).toBeTruthy();
  expect(box("How you know it is right")).toBe("Measured");
});

it("records one use although its answer was lost, and withdraws it", async () => {
  loseAnswers = 1;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Record a use" }));
  press("Record this use");
  expect(screen.getByText("Choose what it is for.")).toBeTruthy();
  type("What for", "handoff");
  type("Who will see it", "Builder");
  type("At which venue", "Gallery A");
  press("Record this use");
  await screen.findByText("Recorded. Nothing was sent.");
  expect(source.approvals).toHaveLength(1);
  press("Withdraw: Handoff, for Builder, at Gallery A");
  await screen.findByText("Withdrawn. Nothing was sent.");
  expect(posts.map((post) => post.body.outcome)).toEqual(["approved", "withdrawn"]);
  expect(screen.getByText("No use is recorded for version 1.")).toBeTruthy();
});

it("says what goes before it deletes, and keeps the two deletions apart", async () => {
  source.items = [item("evd_1")];
  intercept = (path) => path.endsWith("/uses") ? Response.json({ usedBy: [{ kind: "source", id: "src_1", name: "Plan A-101.pdf", deleted: false }, { kind: "scene", id: "s", name: "Room one", deleted: false }] }) : undefined;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Delete the file…" }));
  let dialog = within(screen.getByRole("alertdialog", { name: "Delete the file?" }));
  expect(dialog.getByText(/The reference, its statements and its decisions stay/)).toBeTruthy();
  expect((await dialog.findAllByRole("listitem")).map((entry) => entry.textContent)).toEqual(["Scene: Room one"]);
  expect(posts).toEqual([]);
  fireEvent.click(dialog.getByRole("button", { name: "Delete the file" }));
  await screen.findByText("The file is deleted. The reference and its statements are still here.");
  expect(posts.at(-1)!.path).toBe(`/api/projects/p1/files/${digest(1)}`);
  expect(within(screen.getByTestId("original")).getByText("This file was deleted, so it cannot be shown.")).toBeTruthy();
  expect(row("evd_1").getByText(/The file cannot be opened, so there is nothing to check this against/)).toBeTruthy();

  press("Remove the reference…");
  dialog = within(screen.getByRole("alertdialog", { name: "Remove Plan A-101.pdf from Knowledge?" }));
  expect(dialog.getByText(/1 version in its history, 1 statement and 0 recorded decisions go with it/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Remove the reference" }));
  await waitFor(() => expect(window.location.pathname).toBe("/projects/p1/references"));
  expect(posts.at(-1)).toMatchObject({ method: "DELETE", path: "/api/projects/p1/evidence/sources/src_1" });
});

it("deletes only the file whose uses it showed, also when a newer one comes in while the dialog is open", async () => {
  intercept = (path) => path.endsWith("/uses") ? Response.json({ usedBy: path.includes(digest(2)) ? [{ kind: "scene", id: "s", name: "Room two", deleted: false }] : [] }) : undefined;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Delete the file…" }));
  const dialog = within(screen.getByRole("alertdialog", { name: "Delete the file?" }));
  await dialog.findByText("Nothing else in this project uses it.");
  replaceFile(2);
  comeBack();
  await dialog.findByText(/Version 2 took its place/);
  expect(dialog.getByText(/version 1, is deleted/)).toBeTruthy();
  expect(dialog.queryByText("Nothing else in this project uses it.")).toBeNull();
  expect(dialog.queryByRole("button", { name: "Delete the file" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Look at version 2" }));
  await dialog.findByText("Scene: Room two");
  fireEvent.click(dialog.getByRole("button", { name: "Delete the file" }));
  await screen.findByText("The file is deleted. The reference and its statements are still here.");
  expect(posts.map((post) => post.path)).toEqual([`/api/projects/p1/files/${digest(2)}`]);
});

it("names the earlier versions that lose the same file", async () => {
  replaceFile(2);
  replaceFile(1);
  intercept = (path) => path.endsWith("/uses") ? Response.json({ usedBy: [] }) : undefined;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Delete the file…" }));
  const dialog = within(screen.getByRole("alertdialog", { name: "Delete the file?" }));
  expect(dialog.getByText(/Version 1 uses the same file and loses it too\. Files of other versions stay\./)).toBeTruthy();
});

it("shows two versions side by side without describing the difference", async () => {
  replaceFile(2);
  source.items = [item("evd_1", { status: "needs-review" })];
  show();
  // A statement of the old file opens the old file.
  fireEvent.click((await screen.findByTestId("statement-evd_1")).querySelector("button")!);
  expect(screen.getByTestId("pdf").textContent).toContain(digest(1));
  press("Show version 2");
  expect(screen.getByTestId("pdf").textContent).toContain(digest(2));
  press("Compare version 1 with version 2");
  expect(screen.getAllByTestId("pdf").map((pdf) => pdf.textContent!.includes(digest(1)))).toEqual([true, false]);
  expect(screen.getByText("Compare them yourself: the app does not look for differences.")).toBeTruthy();
  press("Stop comparing");
  expect(screen.getAllByTestId("pdf")).toHaveLength(1);
});

it("a reference that is gone still gives the typed words back, and only to the account that wrote them", async () => {
  let account = "account-a", gone = false;
  intercept = (path) => path === "/api/auth/user" ? Response.json({ id: account }) : gone && path.includes("/evidence/") ? Response.json({ error: "Source not found" }, { status: 404 }) : undefined;
  show();
  await writeOpening();
  gone = true;
  cleanup();
  show();
  await screen.findByRole("heading", { name: "Reference not found" });
  expect(screen.getByText("The opening is 2000 wide")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Back to Knowledge" }).getAttribute("href")).toBe("/projects/p1/references");
  account = "account-b";
  cleanup();
  show();
  await screen.findByRole("heading", { name: "Reference not found" });
  expect(screen.queryByText("The opening is 2000 wide")).toBeNull();
});

it("leads from a statement to the one it disagrees with, also when confirming it is refused", async () => {
  source.items = [item("evd_1"), item("evd_2", {}, width(2.2))];
  const conflicts = [{ evidence: ["evd_9", "evd_2"], axis: "width", valuesMetres: [2, 2.2], outputs: ["opening"] }];
  intercept = (path, method) => method === "GET" && path === "/api/projects/p1/evidence" ? Response.json({ results: [], more: false, conflicts, outdatedPins: [] })
    : path.endsWith("/evd_2/review") ? Response.json({ error: "This conflicts with a confirmed size. Dismiss or correct that one first.", details: conflicts }, { status: 409 }) : undefined;
  show();
  const link = await screen.findByRole("link", { name: "Compare with 2.00 m" });
  expect(link.getAttribute("href")).toBe("/projects/p1/references/conflict/evd_9/evd_2");
  expect(row("evd_1").queryByRole("link")).toBeNull();
  fireEvent.click(row("evd_2").getByRole("button", { name: /^Confirm/ }));
  type("How you know it is right", "Measured");
  press("Confirm");
  expect((await screen.findByRole("link", { name: "Compare the two" })).getAttribute("href")).toBe("/projects/p1/references/conflict/evd_2/evd_9");
});
