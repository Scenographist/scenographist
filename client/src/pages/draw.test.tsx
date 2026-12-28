import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import DrawPage from "./draw";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("keeps the open photo and its Save when the file list fails to refresh, and when the file is missing once (#1231)", async () => {
  const file = "a".repeat(64), url = `/api/projects/p/files/${file}`;
  history.replaceState(null, "", `/draw?project=p&file=${file}`);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("Image", class { onload?: () => void; naturalWidth = 80; naturalHeight = 60; set src(_: string) { queueMicrotask(() => this.onload?.()); } });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  let down = false, missing = false;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => {
    if (queryKey.length === 1) return [{ id: "p", title: "Hall" }];
    if (down) throw new Error("offline");
    return missing ? [] : [{ id: file, name: "hall.jpg", contentType: "image/jpeg", url }];
  } } } });
  render(<QueryClientProvider client={client}><TooltipProvider><DrawPage /></TooltipProvider></QueryClientProvider>);
  await screen.findByTestId("button-save-markup");
  down = true;
  await act(() => client.refetchQueries());
  expect(screen.queryByTestId("markup-photo-unavailable")).toBeNull();
  expect(screen.getByTestId("button-save-markup")).toBeTruthy();
  down = false;
  missing = true;
  await act(() => client.refetchQueries());
  await screen.findByTestId("markup-photo-unavailable");
  missing = false;
  await act(() => client.refetchQueries());
  await waitFor(() => expect(screen.queryByTestId("markup-photo-unavailable")).toBeNull());
  expect(screen.getByTestId("button-save-markup")).toBeTruthy();
});
