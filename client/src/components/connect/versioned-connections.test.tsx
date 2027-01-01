import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { CONNECTORS } from "./catalogue";
import { ConnectDirectory } from "./directory";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const connection = (over: object) => ({
  contract: "scenographist.connect/v1", connectionId: "conn_1", connector: "speckle", label: "Venue model", mode: "versioned", direction: "in", access: "read",
  scope: { projectId: "p1", sceneId: null }, createdAt: "2026-12-09T00:00:00Z", expiresAt: null, revokedAt: null, lastSuccessfulExchange: null,
  host: "speckle.example.test", hasToken: true, ...over,
});
function mount(on: boolean, project?: { id: string; title: string }) {
  const calls: string[] = [];
  let list = [connection({}), connection({ connectionId: "conn_2", label: "Other project", hasToken: false, scope: { projectId: "p2", sceneId: "s2" }, expiresAt: "2020-01-01T00:00:00Z" }), connection({ connectionId: "conn_3", label: "Gone", revokedAt: "2026-12-10T00:00:00Z" })];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (init?.method === "DELETE") { list = list.filter((c) => !url.endsWith(c.connectionId)); return new Response(null, { status: 204 }); }
    return Response.json(url === "/api/connections" ? { connections: list } : []);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  const connectors = CONNECTORS.map((c) => (c.id === "speckle" && on ? { ...c, availability: "available" as const } : c));
  render(<QueryClientProvider client={client}><ConnectDirectory connectors={connectors} project={project} /></QueryClientProvider>);
  return calls;
}

it("asks for no Speckle connections while the catalogue says it is not available", async () => {
  const calls = mount(false);
  await waitFor(() => expect(calls).toContain("GET /api/tokens"));
  expect(screen.queryByTestId("versioned-connections")).toBeNull();
  expect(calls).not.toContain("GET /api/connections");
});

it("lists live connections with server, scope and access, and revokes one", async () => {
  const calls = mount(true);
  const row = await screen.findByTestId("versioned-conn_1");
  expect(row.textContent).toContain("speckle.example.test · Into Scenographist (read only) · One project · private access · nothing imported yet");
  expect(screen.getByTestId("versioned-conn_2").textContent).toContain("One scene · public models only");
  expect(screen.getByTestId("versioned-conn_2").textContent).toContain("Expired");
  expect(screen.queryByText("Gone")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Revoke Venue model" }));
  await waitFor(() => expect(screen.queryByTestId("versioned-conn_1")).toBeNull());
  expect(calls).toContain("DELETE /api/connections/conn_1");
});

it("shows a project only its own connections", async () => {
  mount(true, { id: "p1", title: "Synthetic Venue" });
  await screen.findByTestId("versioned-conn_1");
  expect(screen.queryByTestId("versioned-conn_2")).toBeNull();
});
