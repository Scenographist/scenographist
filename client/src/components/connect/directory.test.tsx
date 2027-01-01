import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { ConnectDirectory, connectionState, type TokenConnection } from "./directory";
import { CONNECTORS, MODE_LABELS } from "./catalogue";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const token = (over: Partial<TokenConnection>): TokenConnection => ({
  id: "tok-1",
  label: "Claude Code",
  clientKind: "other",
  sceneId: null,
  projectId: null,
  access: "write",
  allowSpending: false,
  createdAt: "2026-12-09T00:00:00Z",
  lastUsedAt: null,
  revokedAt: null,
  lastExchangeAt: null,
  conflictScenes: 0,
  ...over,
});

function mount(tokens: TokenConnection[], calls: string[] = []) {
  let list = tokens;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.method === "DELETE") {
        list = list.map((t) => (url.endsWith(t.id) ? { ...t, revokedAt: "2026-12-09T01:00:00Z" } : t));
        return new Response(null, { status: 204 });
      }
      if (url === "/api/tokens") return Response.json(list);
      if (url === "/api/projects") return Response.json([{ id: "p1", title: "Synthetic Venue" }]);
      return Response.json([]);
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConnectDirectory />
    </QueryClientProvider>,
  );
}

describe("Connect directory (#141)", () => {
  it("groups connectors by venue input, scene automation and handoff", () => {
    mount([]);
    for (const group of ["venue", "automation", "handoff"])
      expect(screen.getByTestId(`group-${group}`)).toBeTruthy();
    expect(within(screen.getByTestId("group-venue")).getByTestId("connector-google-drive")).toBeTruthy();
    expect(within(screen.getByTestId("group-handoff")).getByTestId("connector-handoff-packs")).toBeTruthy();
  });

  it("never describes a file-only connector as live sync", () => {
    mount([]);
    const fileOnly = CONNECTORS.filter((c) => c.mode === "files");
    expect(fileOnly.length).toBeGreaterThan(0);
    for (const c of fileOnly) {
      const card = screen.getByTestId(`connector-${c.id}`);
      expect(card.textContent).toContain("Files only");
      expect(card.textContent).toContain("not live sync");
      expect(screen.getByTestId(`mode-${c.id}`).textContent).not.toBe(MODE_LABELS.live);
    }
    expect(MODE_LABELS.files.startsWith("Live")).toBe(false);
  });

  it("marks planned and unverified connectors honestly", () => {
    mount([]);
    expect(screen.getByTestId("connector-google-drive").textContent).toContain("Not available yet");
    expect(screen.getByTestId("connector-dcc-bridges").textContent).toContain("Receiving application not verified");
  });

  it("offers published takes where they work, and links Speckle to its open issue", () => {
    mount([]);
    const takes = screen.getByTestId("connector-frozen-takes");
    expect(takes.textContent).toContain("Available");
    expect(takes.textContent).toContain("does not send the package to anyone");
    expect(within(takes).getByRole("link", { name: "Open" }).getAttribute("href")).toBe("/dashboard");
    const speckle = screen.getByTestId("connector-speckle");
    expect(speckle.textContent).toContain("Not available yet");
    expect(speckle.textContent).toContain("cannot connect to Speckle");
    expect(speckle.textContent).toContain("Tracked in issue #1124.");
  });

  it("lists each connection with direction, scope, last exchange and state, and revokes it", async () => {
    const calls: string[] = [];
    mount(
      [
        token({ id: "a", label: "Reader", access: "read", projectId: "p1", lastExchangeAt: "2026-12-09T00:30:00Z" }),
        token({ id: "b", label: "Editor", sceneId: "s1", conflictScenes: 1, lastExchangeAt: "2026-12-09T00:40:00Z" }),
        token({ id: "c", label: "Gone", revokedAt: "2026-12-08T00:00:00Z" }),
      ],
      calls,
    );
    const reader = await screen.findByTestId("connection-a");
    await waitFor(() => expect(reader.textContent).toContain("Synthetic Venue"));
    expect(reader.textContent).toContain("read only");
    expect(reader.textContent).toContain("last exchange");
    expect(screen.getByTestId("state-a").textContent).toBe("Read-only connection");
    expect(screen.getByTestId("state-b").textContent).toContain("Conflicting revision");
    expect(screen.getByTestId("connection-b").textContent).toContain("One scene");
    expect(screen.queryByTestId("connection-c")).toBeNull();

    fireEvent.click(screen.getByTestId("revoke-a"));
    await waitFor(() => expect(calls).toContain("DELETE /api/tokens/a"));
    await waitFor(() => expect(screen.queryByTestId("connection-a")).toBeNull());
  });

  it("renders read-only, expired, conflicting and unverified-receiver connections as stored", async () => {
    const exchangedAt = "2026-12-09T00:30:00Z";
    mount([
      token({ id: "ro", label: "Reader", access: "read", projectId: "p1", lastExchangeAt: exchangedAt }),
      token({ id: "exp", label: "Old OAuth", projectId: "p1", lastExchangeAt: exchangedAt, expiresAt: "2026-12-08T00:00:00Z" }),
      // A refused stale write from a token that never read: a conflict, but no exchange (#141 server fix).
      token({ id: "cf", label: "Writer", sceneId: "s1", conflictScenes: 1, lastExchangeAt: null }),
      token({ id: "bl", label: "Blender", clientKind: "blender", lastExchangeAt: exchangedAt }),
      token({ id: "oth", label: "Claude Code", clientKind: "other", lastExchangeAt: exchangedAt }),
    ]);
    const ro = await screen.findByTestId("connection-ro");
    await waitFor(() => expect(ro.textContent).toContain("Synthetic Venue"));
    expect(screen.getByTestId("state-ro").textContent).toBe("Read-only connection");
    expect(ro.textContent).toContain(`last exchange ${new Date(exchangedAt).toLocaleString()}`);

    expect(screen.getByTestId("state-exp").textContent).toBe("Expired: connect again from the tool");
    expect(screen.getByTestId("connection-exp").textContent).toContain("Synthetic Venue");

    const cf = screen.getByTestId("connection-cf");
    expect(screen.getByTestId("state-cf").textContent).toContain("Conflicting revision");
    expect(cf.textContent).toContain("One scene");
    expect(cf.textContent).toContain("no exchange yet");
    expect(cf.textContent).not.toContain("last exchange");

    expect(screen.getByTestId("receiver-bl").textContent).toContain("Receiving application not verified");
    expect(screen.getByTestId("state-bl").textContent).toBe("Connected");
    expect(screen.queryByTestId("receiver-oth")).toBeNull();
  });

  it("orders states by urgency, including an expired token", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    expect(connectionState(token({ revokedAt: "x", conflictScenes: 2 }), now)).toBe("revoked");
    expect(connectionState(token({ expiresAt: "2026-12-09T11:00:00Z", conflictScenes: 2 }), now)).toBe("expired");
    expect(connectionState(token({ conflictScenes: 1, access: "read" }), now)).toBe("conflicting revision");
    expect(connectionState(token({ access: "read" }), now)).toBe("read-only connection");
    expect(connectionState(token({ lastExchangeAt: "2026-12-09T10:00:00Z" }), now)).toBe("connected");
    expect(connectionState(token({}), now)).toBe("never used");
  });
});
