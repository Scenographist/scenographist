// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectFilesPanel } from "./project-files-panel";

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/project-file-upload", () => ({ uploadProjectFile: upload }));

const file = (id: string, extra: object) => ({ id, projectId: "p1", name: `${id}.png`, contentType: "image/png", size: 9, createdAt: "2026-12-01T00:00:00.000Z", url: `/api/projects/p1/files/${id}`, status: "ready", ...extra });
let server: unknown[];
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => server } } })}>
    <ProjectFilesPanel projectId="p1" onOpen={() => {}} />
  </QueryClientProvider>);

beforeEach(() => { localStorage.clear(); upload.mockReset(); server = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("lists what the server holds, by origin, and loads no original", async () => {
  server = [file("photo", { origin: "upload", thumbnailUrl: "/api/projects/p1/files/photo?variant=thumb" }), file("marked", { origin: "markup" }), file("bad", { origin: "upload", status: "withdrawn" })];
  const { container } = show();
  await screen.findByTestId("human-output-marked");
  expect(screen.getByTestId("uploaded-file-photo")).toBeTruthy();
  expect(screen.queryByText("bad.png")).toBeNull();
  expect(Array.from(container.querySelectorAll("img")).map((img) => img.getAttribute("src"))).toEqual(["/api/projects/p1/files/photo?variant=thumb"]);
  expect(localStorage.length).toBe(0);
});

it("moves files an earlier version kept in the browser, and keeps the ones that fail", async () => {
  const url = "data:image/png;base64,AAAA", key = "project_p1_uploaded_files";
  localStorage.setItem(key, JSON.stringify([{ name: "a.png", url }, { name: "b.png", url }]));
  vi.stubGlobal("fetch", async () => new Response("x", { headers: { "Content-Type": "image/png" } }));
  upload.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("Connection lost."));
  show();
  fireEvent.click(await screen.findByText("Add to this project"));
  await screen.findByText("1 could not be added. Connection lost.");
  expect(JSON.parse(localStorage.getItem(key)!).map((f: { name: string }) => f.name)).toEqual(["b.png"]);
  upload.mockResolvedValueOnce({});
  fireEvent.click(screen.getByText("Add to this project"));
  await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
  expect(upload).toHaveBeenLastCalledWith("p1", expect.objectContaining({ name: "b.png" }), { origin: "chat-attachment" });
});
