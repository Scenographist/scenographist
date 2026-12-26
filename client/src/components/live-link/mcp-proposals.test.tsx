// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { McpProposalsList } from "./mcp-proposals";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); queryClient.clear(); });

it("offers approval for a live proposal, and only Dismiss with the reason for an expired one (#1094)", async () => {
  const proposal = (id: string, expiredReason: string | null) => ({ id, sceneId: "s1", clientKind: "blender", credits: 20, rows: [], createdAt: "2026-12-02T09:00:00Z", expiredReason });
  const posts: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(url); return Response.json({ error: "This proposal expired." }, { status: 409 }); }
    return Response.json({ proposals: [proposal("p1", null), proposal("p2", "This proposal expired. It waited too long.")] });
  }));
  render(<QueryClientProvider client={queryClient}><McpProposalsList sceneId="s1" /></QueryClientProvider>);
  const old = await screen.findByTestId("row-proposal-p2");
  expect(old.textContent).toContain("It waited too long.");
  expect(screen.getByTestId("button-approve-p1")).toBeTruthy();
  expect(screen.queryByTestId("button-approve-p2")).toBeNull();
  expect(screen.getByTestId("button-reject-p2").textContent).toBe("Dismiss");
  const reads = vi.mocked(fetch).mock.calls.length;
  fireEvent.click(screen.getByTestId("button-approve-p1"));
  // The server refused because it has just expired: say so in words, and read the list again.
  expect((await screen.findByRole("alert")).textContent).toBe("This proposal expired.");
  expect(posts).toEqual(["/api/live-links/proposals/p1/approve"]);
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(reads + 1));
});
