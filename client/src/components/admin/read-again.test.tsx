// A change made while the first read is under way must still show in the list.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { GrantsView } from "./grants";
import { NoticesView } from "./notices";
import { SwitchesView } from "./switches";

const at = "2026-12-30T12:00:00.000Z";
const notice = { id: "n1", severity: "outage", area: "Exports", body: "Synthetic", startsAt: at, endsAt: null, createdAt: at, createdBy: "fixture-operator", endedAt: null, endedBy: null };
const pause = { name: "changes", scope: "all", paused: true, reason: "Synthetic", setAt: at, setBy: "fixture-operator" };
const grant = { userId: "fixture-target", grantedAt: at, grantedBy: null, revokedAt: null, revokedBy: null, reason: "Synthetic" };

afterEach(() => { cleanup(); queryClient.clear(); vi.unstubAllGlobals(); });

it.each([
  ["notice", "/api/admin/notices", { notices: [] }, { notices: [notice] }, "admin-notice-row", NoticesView, "admin-notice-form", ["Part of the service", "What customers need to know"]],
  ["pause", "/api/admin/switches", { switches: [] }, { switches: [pause] }, "admin-switch-row", SwitchesView, "admin-switch-form", []],
  ["grant", "/api/admin/grants", { grants: [] }, { grants: [grant] }, "admin-grant-row", GrantsView, "admin-grant-form", ["User id", "Reason"]],
] as const)("shows a new %s when the first list was read before it", async (_name, path, before, after, row, View, form, fields) => {
  let finishFirst!: (response: Response) => void, saved = false;
  const first = new Promise<Response>((resolve) => { finishFirst = resolve; });
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST") { saved = true; return Promise.resolve(Response.json(after)); }
    if (url === path && reads++ === 0) return first;
    return Promise.resolve(Response.json(url === path && saved ? after : before));
  }));
  render(<QueryClientProvider client={queryClient}><View onDenied={vi.fn()} /></QueryClientProvider>);
  for (const label of fields) fireEvent.change(screen.getByLabelText(label), { target: { value: "fixture" } });
  await act(async () => { fireEvent.submit(screen.getByTestId(form)); });
  await act(async () => { finishFirst(Response.json(before)); });
  expect(await screen.findByTestId(row)).toBeTruthy();
});
