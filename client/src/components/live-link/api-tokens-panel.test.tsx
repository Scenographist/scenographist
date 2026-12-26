import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { ApiTokensPanel, type ApiToken } from "./api-tokens-panel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const token = (over: Partial<ApiToken>): ApiToken => ({
  id: "tok-1",
  label: "Viewer",
  clientKind: "other",
  sceneId: null,
  projectId: null,
  access: "write",
  allowSpending: false,
  createdAt: "2026-12-09T00:00:00Z",
  lastUsedAt: null,
  revokedAt: null,
  ...over,
});

function mount(tokens: ApiToken[], posts: unknown[] = [], sceneId?: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/tokens" && init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return Response.json({ ...token({ id: "tok-new" }), token: "sgt_synthetic" }, { status: 201 });
      }
      if (url === "/api/tokens") return Response.json(tokens);
      if (url === "/api/projects") return Response.json([{ id: "p1", title: "Synthetic Venue" }]);
      return Response.json([]);
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ApiTokensPanel sceneId={sceneId} />
    </QueryClientProvider>,
  );
}

describe("Live link token access and scope (#142)", () => {
  it("shows each token's access and project scope", async () => {
    mount([
      token({ id: "a", label: "Reader", access: "read", projectId: "p1" }),
      token({ id: "b", label: "Editor", sceneId: "s1" }),
    ]);
    const reader = await screen.findByTestId("row-token-a");
    await waitFor(() => expect(reader.textContent).toContain("Synthetic Venue"));
    expect(reader.textContent).toContain("read only");
    const editor = screen.getByTestId("row-token-b");
    expect(editor.textContent).toContain("one scene");
    expect(editor.textContent).not.toContain("read only");
  });

  it("creates a read-and-edit token for all scenes by default, as before", async () => {
    const posts: unknown[] = [];
    mount([], posts);
    fireEvent.click(await screen.findByTestId("button-create-token"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ access: "write", allowSpending: false, clientKind: "other", label: "Other MCP client" });
    expect(posts[0]).not.toHaveProperty("projectId");
  });

  it("offers no project choice inside a scene, where the token is scene-limited", async () => {
    const posts: unknown[] = [];
    mount([], posts, "s1");
    expect(screen.queryByTestId("select-token-project")).toBeNull();
    expect(screen.getByTestId("select-token-access")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-create-token"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ sceneId: "s1", access: "write" });
  });

  it("gives an extra permission only when it is switched on, and shows it on the token (#1287)", async () => {
    const posts: unknown[] = [];
    mount([token({ id: "a", label: "Exporter", scopes: ["export"] })], posts);
    expect((await screen.findByTestId("row-token-a")).textContent).toContain("make export packages and download them");
    fireEvent.click(screen.getByTestId("button-create-token"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ scopes: [] });
    fireEvent.click(screen.getByLabelText("Make export packages and download them"));
    fireEvent.click(screen.getByTestId("button-create-token"));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ scopes: ["export"] });
  });
});
