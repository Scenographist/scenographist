import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ThemeProvider, useTheme } from "./theme-provider";

function Probe() {
  const { theme, setTheme } = useTheme();
  return <button onClick={() => setTheme("light")}>{theme}</button>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("light", "dark");
});

it("renders with the dark default when storage throws, and still applies a chosen theme", () => {
  // Blocked cookies or a sandboxed frame make every storage access throw.
  const denied = () => { throw new DOMException("denied", "SecurityError"); };
  vi.stubGlobal("localStorage", { getItem: denied, setItem: denied, removeItem: denied, clear: denied, key: denied, length: 0 });
  render(<ThemeProvider><Probe /></ThemeProvider>);
  expect(screen.getByRole("button").textContent).toBe("dark");
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  act(() => screen.getByRole("button").click());
  expect(screen.getByRole("button").textContent).toBe("light");
  expect(document.documentElement.classList.contains("light")).toBe(true);
});

it("keeps a saved theme and ignores an unknown saved value", () => {
  localStorage.setItem("theme", "light");
  render(<ThemeProvider><Probe /></ThemeProvider>);
  expect(screen.getByRole("button").textContent).toBe("light");
  cleanup();
  localStorage.setItem("theme", "sepia");
  render(<ThemeProvider><Probe /></ThemeProvider>);
  expect(screen.getByRole("button").textContent).toBe("dark");
});
