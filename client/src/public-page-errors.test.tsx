// The public pages have their own boundaries, outside the signed-in app.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "@/App";
import { queryClient } from "@/lib/queryClient";

vi.mock("@/pages/knowledge", () => ({ default: ({ article }: { article?: string }) => { if (article === "broken") throw new Error("broken"); return <p>Guide {article}</p>; } }));
vi.mock("@/pages/review", () => ({ default: ({ token }: { token: string }) => { if (token === "broken") throw new Error("broken"); return <p>Review {token}</p>; } }));

const login = vi.hoisted(() => ({ broken: true }));
vi.mock("@/pages/login", () => ({ default: () => { if (login.broken) throw new Error("broken"); return <p>Sign in</p>; } }));

beforeEach(() => {
  login.broken = true;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Unauthorized" }, { status: 401 })));
});
afterEach(() => { cleanup(); queryClient.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); history.replaceState(null, "", "/"); });

it.each([["knowledge", "Guide"], ["review", "Review"]])("one failed page under /%s does not hold the next one", async (path, name) => {
  history.replaceState(null, "", `/${path}/broken`);
  render(<App />);
  await screen.findByRole("heading", { name: "Something went wrong" });
  act(() => history.pushState(null, "", `/${path}/fine`));
  expect(await screen.findByText(`${name} fine`)).toBeTruthy();
});

it("a failure outside every page shows a message, and Try Again or another address recovers", async () => {
  history.replaceState(null, "", "/files");
  render(<App />);
  const failed = () => screen.queryByRole("heading", { name: "Something went wrong" });
  await screen.findByRole("heading", { name: "Something went wrong" });
  login.broken = false;
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByText("Sign in")).toBeTruthy();
  login.broken = true;
  act(() => history.pushState(null, "", "/tasks"));
  await waitFor(() => expect(failed()).toBeTruthy());
  act(() => history.pushState(null, "", "/knowledge/fine"));
  expect(await screen.findByText("Guide fine")).toBeTruthy();
});
it("another page takes the title back when the article page never opened", async () => {
  login.broken = false;
  document.title = "Plan the first reveal - Scenographist Help";
  history.replaceState(null, "", "/files");
  render(<App />);
  expect(await screen.findByText("Sign in")).toBeTruthy();
  expect(document.title).toBe("Scenographist - AI-Powered Scenography Platform");
});
