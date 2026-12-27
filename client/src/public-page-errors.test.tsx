// The public pages have their own boundaries, outside the signed-in app.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "@/App";
import { queryClient } from "@/lib/queryClient";

vi.mock("@/pages/guides", () => ({ default: ({ chapter }: { chapter?: string }) => { if (chapter === "broken") throw new Error("broken"); return <p>Guide {chapter}</p>; } }));
vi.mock("@/pages/review", () => ({ default: ({ token }: { token: string }) => { if (token === "broken") throw new Error("broken"); return <p>Review {token}</p>; } }));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Unauthorized" }, { status: 401 })));
});
afterEach(() => { cleanup(); queryClient.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); history.replaceState(null, "", "/"); });

it.each([["guides", "Guide"], ["review", "Review"]])("one failed page under /%s does not hold the next one", async (path, name) => {
  history.replaceState(null, "", `/${path}/broken`);
  render(<App />);
  await screen.findByRole("heading", { name: "Something went wrong" });
  act(() => history.pushState(null, "", `/${path}/fine`));
  expect(await screen.findByText(`${name} fine`)).toBeTruthy();
});
