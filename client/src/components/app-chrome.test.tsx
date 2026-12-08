import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { WorkspaceStatus } from "./app-chrome";

afterEach(cleanup);

it("shows each status bar note once, with no repeated default log text", () => {
  render(<WorkspaceStatus />);
  const notes = Array.from(screen.getByRole("contentinfo", { name: "Workspace status" }).children).map((n) => n.textContent?.trim());
  expect(notes.length).toBeGreaterThan(0);
  expect(new Set(notes).size).toBe(notes.length);
});
