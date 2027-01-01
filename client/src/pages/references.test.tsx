// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { ProjectFileUploadError } from "@/lib/project-file-upload";
import { readUnconfirmed } from "@/lib/unconfirmed-uploads";
import type { ProjectFile } from "@shared/files";
import type { EvidenceSource } from "@shared/project-evidence";
import ReferencesPage from "./references";

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/project-file-upload", async (original) => ({ ...await original<object>(), uploadProjectFile: upload }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const digest = (n: number) => String(n).padStart(64, "0");
const file = (n: number, name: string, extra: Partial<ProjectFile> = {}): ProjectFile => ({
  id: digest(n), projectId: "p1", name, contentType: "application/pdf", size: 2048, createdAt: "2026-12-01T00:00:00.000Z", url: `/api/projects/p1/files/${digest(n)}`, status: "ready", ...extra,
});
const source = (n: number, name: string, extra: Partial<EvidenceSource> = {}): EvidenceSource => ({
  id: `src_${n}`, name, version: 1, fileId: digest(n), state: "ready", url: `/api/projects/p1/files/${digest(n)}`, thumbnailUrl: null,
  createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", needsReview: 0, ...extra,
});

// Synthetic server with the rules of worker/services/project-evidence.ts that the page leans on.
let files: ProjectFile[], sources: EvidenceSource[], posts: { path: string; body: any }[], pageSize: number;
/** Answers in place of the server; returning undefined lets it answer itself. */
let intercept: (path: string, method: string) => Response | Promise<Response> | undefined;
/** The change is stored and its answer never arrives. */
let loseAnswers: number;
/** Files of each reference's earlier versions. */
let earlier: Record<string, string[]>;

beforeEach(() => {
  files = []; sources = []; posts = []; pageSize = 50; loseAnswers = 0; earlier = {};
  intercept = () => undefined;
  upload.mockReset();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/projects/p1/references");
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://references.test"), path = url.pathname, method = init.method ?? "GET";
    const own = await intercept(path + url.search, method);
    if (own) return own;
    if (path === "/api/projects") return Response.json([{ id: "p1", title: "Gallery study" }, { id: "p2", title: "Depot" }]);
    if (path === "/api/projects/p1/files") return Response.json(files);
    if (path.endsWith("/brief-draft")) return Response.json({ error: "No draft" }, { status: 404 });
    if (method === "POST") {
      const body = JSON.parse(String(init.body)), version = /sources\/(src_\d+)\/versions$/.exec(path);
      posts.push({ path, body });
      let answer: Response;
      if (version) {
        const at = sources.find((s) => s.id === version[1])!;
        if (at.version === body.baseVersion + 1 && at.fileId === body.fileId) answer = Response.json(at);
        else if (at.version !== body.baseVersion) return Response.json({ error: "This changed since you opened it. Reload and try again." }, { status: 409 });
        else if (at.fileId === body.fileId) return Response.json({ error: "This is the same file" }, { status: 400 });
        else { (earlier[at.id] ??= []).push(at.fileId); Object.assign(at, { version: at.version + 1, fileId: body.fileId, needsReview: 2 }); answer = Response.json(at); }
      } else {
        const there = sources.find((s) => s.fileId === body.fileId), held = files.find((f) => f.id === body.fileId)!;
        if (!there) sources.unshift(source(Number(held.id), held.name));
        answer = Response.json(there ?? sources[0], { status: there ? 200 : 201 });
      }
      if (loseAnswers-- > 0) throw new TypeError("Failed to fetch");
      return answer;
    }
    if (path.endsWith("/evidence/sources")) {
      const from = Number(url.searchParams.get("cursor") ?? 0), end = from + pageSize;
      return Response.json({ sources: sources.slice(from, end), next: end < sources.length ? String(end) : null });
    }
    const one = sources.find((s) => path.endsWith(`/evidence/sources/${s.id}`));
    if (one) return Response.json({ ...one, versions: [one.fileId, ...earlier[one.id] ?? []].map((fileId, n) => ({ version: one.version - n, fileId, createdAt: "" })), approvals: [], items: [] });
    if (path.endsWith("/evidence")) return Response.json({ results: [], more: false, conflicts: [], outdatedPins: [] });
    return new Response("not found", { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } })}><ReferencesPage /></QueryClientProvider>);
const picked = (name = "Plan A-102.pdf") => new File(["synthetic"], name, { type: "application/pdf" });
const pick = (chosen: File) => fireEvent.change(screen.getByTestId("input-reference-file"), { target: { files: [chosen] } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** What a real upload does on the server: the file is in the project. */
const stores = (n: number) => async (_: string, chosen: File) => {
  const saved = files.find((f) => f.id === digest(n)) ?? file(n, chosen.name, { size: chosen.size });
  if (!files.includes(saved)) files.unshift(saved);
  return { file: saved, duplicate: false };
};

it("lists every page of references with its state in words, each with its own page, and links only to a file that can be opened", async () => {
  pageSize = 2;
  sources = [source(1, "Plan A-101.pdf", { version: 3 }), source(2, "Note.pdf", { needsReview: 2 }), source(3, "Gone.pdf", { state: "missing", url: null }), source(4, "Held.pdf", { state: "withdrawn", url: null })];
  files = [file(1, "Plan A-101.pdf"), file(9, "Wall texts.pdf"), file(8, "Bad.pdf", { status: "withdrawn" })];
  show();
  const table = await screen.findByRole("table", { name: "References" });
  const row = (name: string) => within(table).getByText(name).closest("tr")!;
  expect(within(table).getByRole("link", { name: "Plan A-101.pdf" }).getAttribute("href")).toBe("/projects/p1/references/src_1");
  expect(within(table).getByRole("link", { name: "Open file: Plan A-101.pdf" }).getAttribute("href")).toBe(sources[0].url);
  expect(row("Note.pdf").textContent).toContain("2 to check again");
  expect(row("Gone.pdf").textContent).toContain("File deleted");
  expect(row("Held.pdf").textContent).toContain("Withdrawn");
  for (const name of ["Gone.pdf", "Held.pdf"]) expect(within(row(name)).getAllByRole("link").map((link) => link.textContent)).toEqual([name]);
  // Not the file of a reference, and one that may only be deleted is not offered.
  const others = await screen.findByRole("region", { name: "Other files in this project · 1" });
  expect(others.textContent).toContain("Wall texts.pdf");
  expect(window.localStorage.getItem("scenographist:files:project")).toBe("p1");
});

it("never calls a failed read empty, and tells a missing project apart", async () => {
  let status = 500;
  intercept = (path) => path.includes("/evidence/sources") ? Response.json({ error: "x" }, { status }) : undefined;
  show();
  expect((await screen.findByRole("alert")).textContent).toContain("could not be loaded");
  expect(screen.queryByTestId("references-empty")).toBeNull();
  status = 404;
  press("Try again");
  expect(await screen.findByRole("heading", { name: "Project not found" })).toBeTruthy();
});

it("adds a file, and after a lost answer repeats only the second step", async () => {
  upload.mockImplementation(stores(5));
  loseAnswers = 1;
  show();
  await screen.findByTestId("references-empty");
  press("+ Add a reference");
  expect((screen.getByRole("button", { name: "Choose a file first" }) as HTMLButtonElement).disabled).toBe(true);
  pick(picked());
  press("Add");
  const state = screen.getByTestId("add-reference-state");
  await waitFor(() => expect(state.textContent).toContain("The answer did not arrive. Try again: nothing is added twice. Plan A-102.pdf is kept in the project’s files."));
  expect(document.activeElement).toBe(state);
  press("Try again");
  await waitFor(() => expect(state.textContent).toContain("It was there already, so it was not added twice."));
  expect(upload).toHaveBeenCalledTimes(1);
  expect(posts.map((p) => p.body)).toEqual([{ fileId: digest(5) }, { fileId: digest(5) }]);
  expect(sources).toHaveLength(1);
  press("Done");
  expect(await screen.findByRole("link", { name: "Plan A-102.pdf" })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Knowledge" })));
});

it("keeps an unconfirmed upload's file and name, warns before leaving, and sends the same file again", async () => {
  upload.mockRejectedValueOnce(new ProjectFileUploadError("network", "Connection lost. The server may have received this file. Retry is safe.", true));
  show();
  await screen.findByTestId("references-empty");
  press("+ Add a reference");
  const chosen = picked();
  pick(chosen);
  press("Add");
  await screen.findByText(/Connection lost/);
  expect(readUnconfirmed()).toEqual([{ projectId: "p1", name: chosen.name, size: chosen.size }]);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  upload.mockImplementation(stores(5));
  press("Try again");
  await screen.findByText(/is a reference in Gallery study/);
  expect(upload.mock.calls.map((call) => call[1])).toEqual([chosen, chosen]);
  expect(readUnconfirmed()).toEqual([]);
});

it("Escape during an upload stops it and keeps the sheet and the file", async () => {
  upload.mockImplementation((_: string, __: File, { signal }: { signal: AbortSignal }) => new Promise((_ok, no) =>
    signal.addEventListener("abort", () => no(new ProjectFileUploadError("cancelled", "Transfer cancelled. Retry is safe.", true)))));
  show();
  await screen.findByTestId("references-empty");
  press("+ Add a reference");
  pick(picked());
  press("Add");
  const stop = await screen.findByRole("button", { name: "Stop" });
  expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  fireEvent.keyDown(stop, { key: "Escape" });
  await screen.findByText("Transfer cancelled. Retry is safe.");
  expect(screen.getByText("Plan A-102.pdf")).toBeTruthy();
  expect(upload).toHaveBeenCalledTimes(1);
  press("Cancel");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("puts a newer version in place, and a lost answer is repeated from the same version", async () => {
  sources = [source(1, "Plan A-101.pdf", { version: 3 })];
  files = [file(1, "Plan A-101.pdf"), file(2, "Plan A-102.pdf")];
  loseAnswers = 1;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Use as a reference: Plan A-102.pdf" }));
  expect((screen.getByRole("radio", { name: /Plan A-102/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: /A new version of one/ }));
  expect((screen.getByRole("button", { name: "Choose a reference first" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Which reference"), { target: { value: "src_1" } });
  press("Add");
  await screen.findByText(/The answer did not arrive/);
  // The list already shows the version that was saved.
  await screen.findByRole("option", { name: "Plan A-101.pdf · version 4 now", hidden: true });
  press("Try again");
  await screen.findByText(/is now version 4 of Plan A-101.pdf/);
  expect(posts.map((p) => p.body.baseVersion)).toEqual([3, 3]);
  expect(sources[0].version).toBe(4);
});

it("a version changed in another tab is refused, then added on top of what is there now", async () => {
  sources = [source(1, "Plan A-101.pdf")];
  files = [file(1, "Plan A-101.pdf"), file(2, "Plan A-102.pdf")];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Use as a reference: Plan A-102.pdf" }));
  fireEvent.click(screen.getByRole("radio", { name: /A new version of one/ }));
  fireEvent.change(screen.getByLabelText("Which reference"), { target: { value: "src_1" } });
  sources[0] = source(1, "Plan A-101.pdf", { version: 2, fileId: digest(7) });
  press("Add");
  await screen.findByText(/changed in another tab/);
  await screen.findByRole("option", { name: /version 2 now/, hidden: true });
  press("Try again");
  await screen.findByText(/is now version 3 of Plan A-101.pdf/);
});

it("searches names at once and what was read after typing stops, and opens the page", async () => {
  sources = [source(1, "Plan A-101.pdf"), source(2, "Note.pdf")];
  const item = { id: "evd_1", sourceId: "src_2", version: 1, text: "Widen the opening", status: "suggested", decision: {}, rationale: null, revision: 1, corrects: null, createdAt: "", updatedAt: "" };
  let fail = true;
  intercept = (path) => !path.includes("/evidence?q=") ? undefined : fail ? Response.json({}, { status: 500 })
    : Response.json({ results: [{ item, citation: { sourceId: "src_2", url: sources[1].url, locator: { kind: "pdf", fileId: digest(2), page: 4 } } }], more: true, conflicts: [], outdatedPins: [] });
  show();
  const box = await screen.findByRole("searchbox", { name: "Search names and what was read" });
  expect(screen.queryByRole("button", { name: "Search again" })).toBeNull();
  fireEvent.change(box, { target: { value: "one two three four five six seven eight nine" } });
  expect(screen.getByText("Search for up to 8 words.")).toBeTruthy();
  fireEvent.change(box, { target: { value: "opening" } });
  expect(await screen.findByText("What was read could not be searched. Only names are shown.")).toBeTruthy();
  fail = false;
  press("Search again");
  const page = await screen.findByRole("link", { name: "Open page 4: Note.pdf" });
  expect(page.getAttribute("href")).toBe(`${sources[1].url}#page=4`);
  expect(page.closest("li")!.textContent).toContain("not confirmed");
  expect(screen.getByRole("link", { name: "Widen the opening" }).getAttribute("href")).toBe("/projects/p1/references/src_2?statement=evd_1");
  expect(screen.queryByText("Plan A-101.pdf")).toBeNull();
  expect(screen.getByText(/Found in 1 reference\. It does not look inside the files\. There are more matches/)).toBeTruthy();
  const asked = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("?q="));
  expect(asked).toHaveLength(2);
  press("Clear the search");
  expect(await screen.findByText("Plan A-101.pdf")).toBeTruthy();
  expect(document.activeElement).toBe(box);
});

it("shows what the saved brief read, without copying it", async () => {
  intercept = (path) => path.endsWith("/brief-draft") ? Response.json({ assertions: [{ id: "a", status: "confirmed", outputIds: ["o"], locator: { kind: "pdf", page: 2 }, intent: { role: "dimension", axis: "width", metres: 2, metresPerUnit: 1 } }] }) : undefined;
  show();
  const brief = await screen.findByRole("region", { name: "Read in the saved brief · 1" });
  expect(brief.textContent).toContain("width 2.00 m · PDF page 2 · confirmed");
  expect(posts).toEqual([]);
});

it("/references opens the last project, or lets a person choose", async () => {
  window.history.replaceState(null, "", "/references");
  const first = show();
  expect((await screen.findByRole("link", { name: "Depot" })).getAttribute("href")).toBe("/projects/p2/references");
  expect(window.location.pathname).toBe("/references");
  first.unmount();
  window.localStorage.setItem("scenographist:files:project", "p1");
  act(() => { show(); });
  await waitFor(() => expect(window.location.pathname).toBe("/projects/p1/references"));
});

/** Stop, Escape and leaving arrive when the server already has the file, while its small picture is still being saved. */
const storesLate = (n: number) => {
  let finish = () => {};
  upload.mockImplementation(async (project: string, chosen: File) => {
    const receipt = await stores(n)(project, chosen);
    await new Promise<void>((resolve) => { finish = resolve; });
    return receipt;
  });
  return () => act(async () => finish());
};

it("Stop after the file was stored keeps it in the project and adds no reference", async () => {
  const finish = storesLate(5);
  show();
  await screen.findByTestId("references-empty");
  press("+ Add a reference");
  pick(picked());
  press("Add");
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  await finish();
  await screen.findByText("Stopped. Plan A-102.pdf is kept in the project’s files, but it was not added to Knowledge.");
  expect(posts).toEqual([]);
  expect(readUnconfirmed()).toEqual([]);
  // Changing one's mind sends nothing again.
  press("Add");
  await screen.findByText(/is a reference in Gallery study/);
  expect(upload).toHaveBeenCalledTimes(1);
});

it("leaving the page after the file was stored adds no reference", async () => {
  const finish = storesLate(5);
  const page = show();
  await screen.findByTestId("references-empty");
  press("+ Add a reference");
  pick(picked());
  press("Add");
  await screen.findByRole("button", { name: "Stop" });
  await waitFor(() => expect(files).toHaveLength(1));
  page.unmount();
  await finish();
  expect(posts).toEqual([]);
});

it("the same file brings a deleted one back, and is not refused as a version", async () => {
  sources = [source(5, "Plan A-101.pdf", { state: "missing", url: null })];
  upload.mockImplementation(async (project: string, chosen: File) => {
    Object.assign(sources[0], { state: "ready", url: `/api/projects/p1/files/${digest(5)}` });
    return stores(5)(project, chosen);
  });
  show();
  expect(await screen.findByText("Add the file again, or a newer version")).toBeTruthy();
  press("+ Add a reference");
  pick(picked("Plan A-101.pdf"));
  fireEvent.click(screen.getByRole("radio", { name: /A new version of one/ }));
  fireEvent.change(screen.getByLabelText("Which reference"), { target: { value: "src_5" } });
  press("Add");
  expect((await screen.findByText(/This is the file Plan A-101.pdf already has, so it is still version 1\./)).textContent).toContain("It can be opened.");
  expect(posts).toEqual([]);
  press("Done");
  expect(await screen.findByRole("link", { name: "Plan A-101.pdf" })).toBeTruthy();
});

it("says that an empty list could not be refreshed", async () => {
  upload.mockImplementation(stores(5));
  show();
  await screen.findByTestId("references-empty");
  loseAnswers = 1;
  intercept = (path, method) => method === "GET" && path.includes("/evidence/sources") ? Response.json({}, { status: 500 }) : undefined;
  press("+ Add a reference");
  pick(picked());
  press("Add");
  await screen.findByText(/The answer did not arrive/);
  press("Cancel");
  expect((await screen.findByRole("alert")).textContent).toContain("This list could not be refreshed. It may be out of date.");
  intercept = () => undefined;
  press("Try again");
  expect(await screen.findByRole("link", { name: "Plan A-102.pdf" })).toBeTruthy();
});

it("search says that statements to check again are left out", async () => {
  sources = [source(1, "Plan A-101.pdf", { needsReview: 1 })];
  show();
  fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "exit clear" } });
  expect(await screen.findByText(/^No reference found\..*Statements to check again, or from a file that cannot be opened, are not searched\.$/)).toBeTruthy();
});

it("an earlier version is not an unused file, and the sheet names its reference", async () => {
  sources = [source(2, "Plan A-101.pdf", { version: 2 })];
  earlier = { src_2: [digest(1)] };
  files = [file(2, "Plan A-102.pdf"), file(1, "Old plan.pdf"), file(3, "Wall texts.pdf")];
  show();
  const others = await screen.findByRole("region", { name: "Other files in this project · 1" });
  expect(others.textContent).not.toContain("Old plan.pdf");
  press("+ Add a reference");
  press("Already in this project");
  expect(screen.getByRole("radio", { name: /Old plan\.pdf.*An earlier version of Plan A-101\.pdf/ })).toBeTruthy();
});

it("a history that cannot be read never offers an earlier version as unused", async () => {
  sources = [source(2, "Plan A-101.pdf", { version: 2 })];
  earlier = { src_2: [digest(1)] };
  files = [file(2, "Plan A-102.pdf"), file(1, "Old plan.pdf")];
  intercept = (path) => path.endsWith("/sources/src_2") ? Response.json({}, { status: 500 }) : undefined;
  show();
  expect((await screen.findByRole("alert")).textContent).toContain("other files could not be loaded");
  expect(screen.queryByText("Old plan.pdf")).toBeNull();
  intercept = () => undefined;
  press("Try again");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("a refusal after the sheet was closed is said on the page, with the file ready to try again", async () => {
  files = [file(2, "Plan A-102.pdf")];
  let answer = (_: Response) => {};
  intercept = (_, method) => method === "POST" ? new Promise<Response>((resolve) => { answer = resolve; }) : undefined;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Use as a reference: Plan A-102.pdf" }));
  press("Add");
  await screen.findByText("Adding it to Knowledge…");
  fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => answer(Response.json({ error: "A project keeps up to 200 sources. Remove one first." }, { status: 409 })));
  expect((await screen.findByRole("alert")).textContent).toContain("Plan A-102.pdf: A project keeps up to 200 sources.");
  press("Try again");
  expect((await screen.findByRole("radio", { name: /Plan A-102/ }) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("dropping several files adds none, and does not call the earlier choice a retry", async () => {
  show();
  await screen.findByTestId("references-empty");
  press("+ Add a reference");
  pick(picked("A.pdf"));
  fireEvent.drop(screen.getByTestId("add-reference"), { dataTransfer: { files: [picked("B.pdf"), picked("C.pdf")] } });
  await screen.findByText("Add one file at a time. None of these was added.");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
  expect(screen.getByText("A.pdf")).toBeTruthy();
});

it("keeps the chosen project file in the list after a lost answer", async () => {
  files = [file(2, "Plan A-102.pdf")];
  loseAnswers = 1;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Use as a reference: Plan A-102.pdf" }));
  press("Add");
  await screen.findByText(/The answer did not arrive/);
  // The refreshed list already has the reference.
  await screen.findByTestId("source-src_2");
  expect((screen.getByRole("radio", { name: /Plan A-102/ }) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByText(/No other files in this project/)).toBeNull();
});

it("tells how to reach this project's brief, and does not promise to open it", async () => {
  intercept = (path) => path.endsWith("/brief-draft") ? Response.json({ assertions: [{ id: "a", status: "confirmed", outputIds: ["o"], locator: { kind: "pdf", page: 2 }, intent: { role: "dimension", axis: "width", metres: 2, metresPerUnit: 1 } }] }) : undefined;
  show();
  const brief = await screen.findByRole("region", { name: "Read in the saved brief · 1" });
  expect(brief.textContent).toContain("go to Scenes, choose Gallery study, then “Saved draft and experience details” and “Resume saved draft”.");
});

it("names the sizes that disagree, one link a pair, and says when that could not be read", async () => {
  sources = [source(1, "Plan A-101.pdf")];
  let answer: () => Response = () => Response.json({ error: "Busy" }, { status: 503 });
  intercept = (path, method) => (method === "GET" && path === "/api/projects/p1/evidence" ? answer() : undefined);
  show();
  const failed = await screen.findByText("Which sizes disagree could not be read.");
  const conflict = (n: number) => ({ evidence: ["evd_1", `evd_${n}`], axis: "width", valuesMetres: [2, n / 10], outputs: ["opening"] });
  answer = () => Response.json({ results: [], more: false, conflicts: [22, 23, 24, 25, 26, 27].map(conflict), outdatedPins: [] });
  fireEvent.click(within(failed.parentElement!).getByRole("button", { name: "Try again" }));
  const link = await screen.findByRole("link", { name: "Width of “opening”: 2.00 m or 2.20 m" });
  expect(link.getAttribute("href")).toBe("/projects/p1/references/conflict/evd_1/evd_22");
  const list = within(screen.getByRole("list", { name: "Sizes that disagree" }));
  expect(list.getAllByRole("link")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Show all 6" }));
  expect(list.getAllByRole("link")).toHaveLength(6);
});
