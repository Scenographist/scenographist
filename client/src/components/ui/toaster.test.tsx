import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { toast } from "@/hooks/use-toast";
import { Toaster } from "./toaster";

afterEach(cleanup);

// #458: tests target the visible description by its marker, and the copy that
// Radix announces to assistive technology stays, without the marker.
it("marks the one visible toast description and still announces it in a live region", async () => {
  render(<Toaster />);
  act(() => { toast({ variant: "destructive", description: "Synthetic failure." }); });

  const marked = Array.from(document.querySelectorAll('[data-testid="toast-description"]'));
  expect(marked.map((node) => node.textContent)).toEqual(["Synthetic failure."]);
  // Radix renders the announcement two frames later and keeps it for a second.
  const announcements = () =>
    Array.from(document.querySelectorAll('[role="status"][aria-live="assertive"]')).filter((region) =>
      region.textContent?.includes("Synthetic failure."),
    );
  await waitFor(() => expect(announcements()).toHaveLength(1));
  const regions = announcements();
  expect(regions[0].querySelector('[data-testid="toast-description"]')).toBeNull();
  expect(marked[0].closest('[aria-live="assertive"]')).toBeNull();
});
