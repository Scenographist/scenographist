import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import type { ProjectFile } from "@shared/files";
import FilesPage, { uploadContentType } from "./files";
import { formatBytes } from "@/lib/format-bytes";

// Synthetic server: one project, files kept in memory and keyed by content, as the Worker does.
let stored: ProjectFile[];
const xhrs: FakeXHR[] = [];

class FakeXHR {
  status = 0;
  responseText = "";
  withCredentials = false;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: File | null = null;
  upload: { onprogress: ((e: { loaded: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() { xhrs.push(this); }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(body: File) { this.body = body; }
  abort() { this.onabort?.(); }
  progress(loaded: number) { this.upload.onprogress?.({ loaded }); }
  fail() { this.onerror?.(); }
  finish() {
    const id = `${this.body!.name.length}`.padStart(64, "0");
    const existing = stored.find((f) => f.id === id);
    const file: ProjectFile = existing ?? {
      id, projectId: "p1", name: decodeURIComponent(this.headers["X-Filename"]), contentType: this.headers["Content-Type"],
      size: this.body!.size, createdAt: "2026-12-09T00:00:00.000Z", url: `/api/projects/p1/files/${id}`,
    };
    if (!existing) stored.push(file);
    this.status = existing ? 200 : 201;
    this.responseText = JSON.stringify(file);
    this.onload?.();
  }
}

beforeEach(() => {
  stored = [];
  xhrs.length = 0;
  window.history.replaceState(null, "", "/files");
  window.localStorage.clear();
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/projects") return Response.json([{ id: "p1", title: "Site visit" }, { id: "p2", title: "Pavilion" }]);
    if (url === "/api/projects/p1/files") return Response.json(stored);
    if (url === "/api/projects/p2/files") return Response.json([]);
    return new Response("not found", { status: 404 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderFiles() {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  return render(<QueryClientProvider client={client}><FilesPage /></QueryClientProvider>);
}
const photo = (name = "site.jpg", bytes = 2048) => new File([new Uint8Array(bytes)], name, { type: "image/jpeg" });
const pick = (file: File) => fireEvent.change(screen.getByTestId("input-upload-files"), { target: { files: [file] } });

it("shows an empty state, not mock data, for a project with no files", async () => {
  renderFiles();
  expect(await screen.findByTestId("files-empty")).toBeTruthy();
  expect(screen.queryByText(/Theater Stage Render/)).toBeNull();
  expect(screen.getByTestId("files-summary").textContent).toContain("0 files");
  // The chosen project is in the URL so reopening the page returns to it.
  await waitFor(() => expect(window.location.search).toBe("?project=p1"));
});

it("uploads with progress, then lists the file from the server", async () => {
  renderFiles();
  await screen.findByTestId("files-empty");
  act(() => pick(photo()));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  const xhr = xhrs[0];
  expect([xhr.method, xhr.url, xhr.headers["Content-Type"], xhr.headers["X-Filename"]]).toEqual(["POST", "/api/projects/p1/files", "image/jpeg", "site.jpg"]);
  act(() => xhr.progress(1024));
  expect(screen.getByText("1.0 KB of 2.0 KB")).toBeTruthy();
  act(() => xhr.finish());
  expect(await screen.findByText("site.jpg")).toBeTruthy();
  await waitFor(() => expect(screen.queryByTestId("upload-queue")).toBeNull());
  expect(screen.getByTestId("files-summary").textContent).toContain("1 file · 2.0 KB");
});

it("lists an upload that commits while the project's first listing is still in flight", async () => {
  // The first listing reads the bucket before the upload commits and answers after it.
  const base = globalThis.fetch as (url: string) => Promise<Response>;
  let held = false;
  let release: () => void = () => {};
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url !== "/api/projects/p1/files" || held) return base(url);
    held = true;
    const snapshot = [...stored];
    await new Promise<void>((resolve) => { release = resolve; });
    return Response.json(snapshot);
  }));
  renderFiles();
  await waitFor(() => expect(held).toBe(true));
  act(() => pick(photo()));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  act(() => xhrs[0].finish());
  await waitFor(() => expect(screen.queryByTestId("upload-queue")).toBeNull());
  act(() => release());
  await waitFor(() => expect(screen.getByTestId("files-summary").textContent).toContain("1 file · 2.0 KB"));
  expect(await screen.findByText("site.jpg")).toBeTruthy();
});

it("keeps a failed upload with Retry, and the retry sends the same file once", async () => {
  renderFiles();
  await screen.findByTestId("files-empty");
  act(() => pick(photo("plan.jpg")));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  act(() => xhrs[0].fail());
  const item = await screen.findByTestId("upload-item");
  await waitFor(() => expect(item.dataset.status).toBe("failed"));
  expect(within(item).getByText(/Connection lost\. The server may have received this file\. Retry is safe/)).toBeTruthy();
  fireEvent.click(within(item).getByTestId("button-retry-upload"));
  expect(xhrs).toHaveLength(2);
  expect(xhrs[1].body).toBe(xhrs[0].body);
  act(() => xhrs[1].finish());
  expect(await screen.findByText("plan.jpg")).toBeTruthy();
  expect(stored).toHaveLength(1);
});

it("cancels a transfer and honestly reports the uncertain server outcome", async () => {
  renderFiles();
  await screen.findByTestId("files-empty");
  act(() => pick(photo()));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  fireEvent.click(screen.getByTestId("button-cancel-upload"));
  await waitFor(() => expect(screen.getByTestId("upload-item").dataset.status).toBe("cancelled"));
  expect(screen.getByText(/Transfer cancelled\. The server may have received this file/)).toBeTruthy();
  expect(stored).toHaveLength(0);
});

it("reconciles a committed upload whose response was lost, then safely retries the original File", async () => {
  renderFiles();
  await screen.findByTestId("files-empty");
  act(() => pick(photo()));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  const first = xhrs[0];
  const staleLoad = first.onload;
  // The synthetic server commits, but the browser receives only a network error.
  first.onload = null;
  first.finish();
  act(() => first.fail());
  await waitFor(() => expect(screen.getByTestId("upload-item").dataset.status).toBe("failed"));
  expect(await screen.findByTestId(`file-card-${stored[0].id}`)).toBeTruthy();
  fireEvent.click(screen.getByTestId("button-retry-upload"));
  expect(xhrs).toHaveLength(2);
  expect(xhrs[1].body).toBe(first.body);
  act(() => staleLoad?.());
  expect(screen.getByTestId("upload-item").dataset.status).toBe("uploading");
  act(() => xhrs[1].finish());
  await waitFor(() => expect(screen.queryByTestId("upload-queue")).toBeNull());
  expect(stored).toHaveLength(1);
});

it("aborts active transfers on unmount and ignores their late callbacks", async () => {
  const view = renderFiles();
  await screen.findByTestId("files-empty");
  act(() => pick(photo()));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  const abort = vi.spyOn(xhrs[0], "abort");
  const lateProgress = xhrs[0].upload.onprogress;
  view.unmount();
  expect(abort).toHaveBeenCalledOnce();
  expect(xhrs[0].onload).toBeNull();
  expect(xhrs[0].upload.onprogress).toBeNull();
  act(() => lateProgress?.({ loaded: 2048 }));
  await Promise.resolve();
  expect(stored).toHaveLength(0);
});

it("refuses unsupported and oversized files before sending", async () => {
  renderFiles();
  await screen.findByTestId("files-empty");
  act(() => pick(new File(["x"], "notes.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })));
  expect(await screen.findByText(/can't be uploaded/)).toBeTruthy();
  act(() => pick(photo("huge.jpg", 25 * 1024 * 1024 + 1)));
  expect(await screen.findByText(/Larger than 25 MB/)).toBeTruthy();
  expect(xhrs).toHaveLength(0);
});

it("maps types the browser leaves blank and formats sizes", () => {
  expect(uploadContentType({ name: "deck.STL", type: "" })).toBe("model/stl");
  expect(uploadContentType({ name: "set.glb", type: "" })).toBe("model/gltf-binary");
  expect(uploadContentType({ name: "a.heic", type: "image/heic" })).toBeNull();
  expect(formatBytes(512)).toBe("512 B");
  expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
});

it("offers camera capture on the phone and labels icon-only controls", async () => {
  renderFiles();
  await screen.findByTestId("files-empty");
  const camera = screen.getByTestId("input-take-photo") as HTMLInputElement;
  expect([camera.accept, camera.getAttribute("capture")]).toEqual(["image/*", "environment"]);
  expect(screen.getByRole("button", { name: "Grid view" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "List view" })).toBeTruthy();
});

// #355: Files and Settings describe the same reading, and a missing one is never a zero.
const listed = (size: unknown = 2048) => ({ id: "a".repeat(64), projectId: "p1", name: "plan.pdf", contentType: "application/pdf", size, createdAt: "2026-12-09T00:00:00.000Z", url: "/api/projects/p1/files/a" });
function serveFiles(answers: { projects?: () => Response | Promise<Response>; files: () => Response | Promise<Response> }) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/projects") return answers.projects?.() ?? Response.json([{ id: "p1", title: "Site visit" }]);
    if (url === "/api/projects/p1/files") return answers.files();
    return new Response("not found", { status: 404 });
  }));
}
const unavailable = () => Response.json({ error: "Synthetic refusal" }, { status: 503 });
const summary = () => screen.getByTestId("files-summary").textContent;

it("never shows a zero total while the first reading is loading or after it fails, then recovers", async () => {
  let answer!: (response: Response) => void;
  let next: () => Response | Promise<Response> = () => new Promise<Response>((resolve) => { answer = resolve; });
  serveFiles({ files: () => next() });
  renderFiles();
  await waitFor(() => expect(summary()).toBe("Reading files…"));
  await act(async () => answer(unavailable()));
  await waitFor(() => expect(summary()).toBe("File total unavailable"));
  expect(screen.queryByTestId("files-freshness")).toBeNull();
  expect(screen.queryByTestId("files-empty")).toBeNull();
  next = () => Response.json([listed()]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(summary()).toBe("1 file · 2.0 KB"));
});

it("keeps the last list, total and time after a failed refresh, warns, and clears the warning on success", async () => {
  let next = () => Response.json([listed()]);
  serveFiles({ files: () => next() });
  renderFiles();
  await waitFor(() => expect(summary()).toBe("1 file · 2.0 KB"));
  const time = () => screen.getByTestId("files-freshness").querySelector("time")!.dateTime;
  const read = time();
  next = unavailable;
  fireEvent.click(screen.getByRole("button", { name: "Refresh files" }));
  expect((await screen.findByRole("alert")).textContent).toContain("may be out of date");
  expect(summary()).toBe("1 file · 2.0 KB");
  expect(screen.getByText("plan.pdf")).toBeTruthy();
  expect(time()).toBe(read);
  next = () => Response.json([listed(4096)]);
  fireEvent.click(screen.getByRole("button", { name: "Refresh files" }));
  await waitFor(() => expect(summary()).toBe("1 file · 4.0 KB"));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("gives no total for a malformed size, and says when the projects themselves cannot be read", async () => {
  serveFiles({ files: () => Response.json([listed(null)]) });
  renderFiles();
  await waitFor(() => expect(summary()).toBe("1 file · total size unavailable"));
  cleanup();
  let projects = unavailable;
  serveFiles({ projects: () => projects(), files: () => Response.json([]) });
  renderFiles();
  await waitFor(() => expect(summary()).toBe("Your projects could not be loaded"));
  projects = () => Response.json([{ id: "p1", title: "Site visit" }]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(summary()).toBe("0 files · 0 B"));
});

// #154: the list says the type in words, and Sort is always in view.
it("sorts by newest first and names each file's type in the list", async () => {
  const entry = (n: number, name: string, contentType: string, size: number, day: string) => ({ ...listed(size), id: String(n).repeat(64), name, contentType, createdAt: `2026-12-${day}T00:00:00.000Z` });
  serveFiles({ files: () => Response.json([
    entry(1, "Archive plan.dxf", "application/dxf", 4096, "01"),
    entry(2, "Site.png", "image/png", 1024, "03"),
    entry(3, "Rigging notes.pdf", "application/pdf", 2048, "02"),
  ]) });
  renderFiles();
  fireEvent.click(await screen.findByRole("button", { name: "List view" }));
  await screen.findAllByTestId(/^file-row-/);
  const rows = () => screen.getAllByTestId(/^file-row-/);
  expect(rows().map((row) => within(row).getAllByRole("cell")[1].textContent)).toEqual(["Image", "Document", "3D & CAD"]);
  expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["Name", "Type", "Size", "Modified", "Actions"]);
  expect(screen.getByTestId("select-files-sort").textContent).toBe("Sort: Modified");
  expect(screen.getByRole("combobox", { name: "Sort: Modified" })).toBeTruthy();
  // Names that fit are text; there is nothing to press on them.
  expect(within(rows()[0]).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Actions for Site.png"]);
});

it("names what uses a file before deleting it, and draws small pictures only", async () => {
  const id = "7".repeat(64), url = `/api/projects/p1/files/${id}`;
  stored = [{ id, projectId: "p1", name: "plan.png", contentType: "image/png", size: 5, createdAt: "2026-12-09T00:00:00.000Z", url, thumbnailUrl: `${url}?variant=thumb` },
    { id: "8".repeat(64), projectId: "p1", name: "old.png", contentType: "image/png", size: 5, createdAt: "2026-12-08T00:00:00.000Z", url: `/api/projects/p1/files/${"8".repeat(64)}` }];
  const deletes: string[] = [], base = fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    if (init?.method !== "DELETE") return base(input, init);
    deletes.push(input);
    if (input.endsWith("?confirm=used")) { stored = []; return new Response(null, { status: 204 }); }
    return Response.json({ error: "used", details: { reason: "file_in_use", usedBy: [{ kind: "scene", id: "s1", name: "Main hall", deleted: true }] } }, { status: 409 });
  }));
  vi.stubGlobal("confirm", () => true);
  const { container } = renderFiles();
  await screen.findByText("plan.png");
  fireEvent.click(screen.getByLabelText(/grid/i));
  await screen.findByTestId(`file-card-${id}`);
  expect(Array.from(container.querySelectorAll("img")).map((img) => img.getAttribute("src"))).toEqual([`${url}?variant=thumb`]);
  fireEvent.keyDown(screen.getByTestId(`button-file-actions-${id}`), { key: "Enter" });
  fireEvent.click(await screen.findByText("Delete"));
  expect(await screen.findByText("Scene: Main hall (recently deleted)")).toBeTruthy();
  expect(deletes).toEqual([url]);
  fireEvent.click(screen.getByText("Delete anyway"));
  await waitFor(() => expect(deletes).toEqual([url, `${url}?confirm=used`]));
  await waitFor(() => expect(screen.queryByTestId("file-in-use")).toBeNull());
});

it("names a sound as a sound, not as a model", async () => {
  stored = [{
    id: "a".repeat(64), projectId: "p1", name: "wind.wav", contentType: "audio/wav", size: 1004,
    createdAt: "2026-12-27T00:00:00.000Z", url: `/api/projects/p1/files/${"a".repeat(64)}`,
  }];
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(<QueryClientProvider client={client}><FilesPage /></QueryClientProvider>);
  const card = await screen.findByTestId(`file-card-${"a".repeat(64)}`);
  expect(card.textContent).toContain("Sound");
  expect(card.textContent).not.toContain("CAD");
});
