import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import type { ProjectFile } from "@shared/files";
import FilesPage, { formatBytes, uploadContentType } from "./files";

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
