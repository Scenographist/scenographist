import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import type { Take } from "@shared/takes";
import { SeparateDesign } from "./separate-design";

const scene = { id: "scene", projectId: "project", title: "Gallery A", revision: 7 } as Scene;
const take = { id: "t2", number: 2 } as Take;
let answers: (() => Response | Promise<Response>)[];
let sent: { requestId: string; title: string }[];
const made = () => Response.json({ id: "new", projectId: "project", title: "Gallery A, option B" }, { status: 201 });
const lost = () => { throw new TypeError("Failed to fetch"); };
const refuse = (status: number, error: string) => () => Response.json({ error }, { status });
beforeEach(() => {
  answers = []; sent = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => { sent.push(JSON.parse(init.body as string)); return answers.shift()!(); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });

const onOpenScene = vi.fn(), onClose = vi.fn();
/** The panel keeps the typed name. */
function Panel() {
  const [name, setName] = useState<string>();
  return <SeparateDesign take={take} scene={scene} name={name} onName={setName} onClose={onClose} onOpenScene={onOpenScene} />;
}
/** A new client is a reloaded page: only what the tab stored is left. */
const show = (client = new QueryClient()) => {
  const page = render(<QueryClientProvider client={client}><Panel /></QueryClientProvider>);
  return { client, ...page };
};
const start = () => fireEvent.click(screen.getByRole("button", { name: "Start separate design" }));

it("says this scene does not change and what is left out, then offers the new scene without opening it", async () => {
  answers = [made];
  show();
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "A separate design from Take 2" }));
  expect(screen.getByText(/“Gallery A” does not change/)).toBeTruthy();
  expect(screen.getByText(/Not carried over: review links, comments, the approval/)).toBeTruthy();
  start();
  const open = await screen.findByRole("link", { name: "Open “Gallery A, option B”" });
  expect(open.getAttribute("href")).toBe("/studio/new");
  expect(location.pathname).toBe("/");
  expect(onOpenScene).not.toHaveBeenCalled();
  expect(sent).toEqual([{ requestId: expect.any(String), title: "Gallery A, option B" }]);
});
it("starts over plain http, where the browser has no randomUUID", async () => {
  const randomUUID = crypto.randomUUID;
  Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
  try {
    answers = [made];
    show();
    start();
    await screen.findByRole("link");
    expect(sent[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  } finally {
    Object.defineProperty(crypto, "randomUUID", { value: randomUUID, configurable: true });
  }
});
it("after a lost reply, asks again with the same request, also after closing and after a reload", async () => {
  answers = [lost, refuse(500, "Down"), made];
  const first = show();
  fireEvent.change(screen.getByLabelText("Name of the new scene"), { target: { value: "Wider" } });
  start();
  expect((await screen.findByRole("alert")).textContent).toContain("It is not known whether “Wider” was started");
  // Another name would be another request.
  expect((screen.getByLabelText("Name of the new scene") as HTMLInputElement).disabled).toBe(true);
  first.unmount();
  const again = show(first.client);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Down. It is not known"));
  again.unmount();
  show();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("link");
  expect(new Set(sent.map((s) => JSON.stringify(s))).size).toBe(1);
  expect(sent).toHaveLength(3);
});
it("a refusal starts nothing, says why, and lets the name be changed for a new request", async () => {
  answers = [refuse(422, "This take breaks a rule"), made];
  show();
  start();
  expect((await screen.findByRole("alert")).textContent).toBe("Nothing was started: This take breaks a rule");
  fireEvent.change(screen.getByLabelText("Name of the new scene"), { target: { value: "Other" } });
  start();
  await screen.findByRole("link");
  expect(sent[1].requestId).not.toBe(sent[0].requestId);
});
const paused = () => Response.json({ error: "Editing is paused. Nothing was saved.", details: { capability: "changes", reason: "paused" } }, { status: 503 });
it.each([
  ["a pause", paused, "Editing is paused. Nothing was saved."],
  ["a limit", refuse(429, "Too many requests"), "Too many requests"],
  ["a missing take", refuse(404, "Take not found"), "Take not found"],
  ["no access", refuse(403, "Not allowed"), "Not allowed"],
  ["an ended session", refuse(401, "Unauthorized"), "Your session has ended. Sign in again."],
])("%s on the first try starts nothing and leaves the name open", async (_what, answer, reason) => {
  answers = [answer];
  show();
  fireEvent.change(screen.getByLabelText("Name of the new scene"), { target: { value: "Wider" } });
  start();
  expect((await screen.findByRole("alert")).textContent).toBe(`Nothing was started: ${reason}`);
  const field = screen.getByLabelText("Name of the new scene") as HTMLInputElement;
  expect([field.value, field.disabled]).toEqual(["Wider", false]);
  expect(sessionStorage.length).toBe(0);
});
it.each([["a pause", paused], ["a limit", refuse(429, "Too many requests")], ["an ended session", refuse(401, "Unauthorized")]])("%s after a lost reply does not settle the earlier try: the same request is kept", async (_what, answer) => {
  answers = [lost, answer, made];
  show();
  start();
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("It is still not known whether the earlier try started “Gallery A, option B”."));
  expect((screen.getByLabelText("Name of the new scene") as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("link");
  expect(sent).toHaveLength(3);
  expect(new Set(sent.map((s) => JSON.stringify(s))).size).toBe(1);
});
it("after a lost reply, says that the scene was made and deleted, and keeps the name for a new request", async () => {
  const deleted = "This creation completed, but its scene was deleted; start a new scene";
  answers = [lost, refuse(409, deleted), made];
  const first = show();
  fireEvent.change(screen.getByLabelText("Name of the new scene"), { target: { value: "Wider" } });
  start();
  await screen.findByRole("alert");
  first.unmount();
  show();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(deleted));
  expect((screen.getByLabelText("Name of the new scene") as HTMLInputElement).value).toBe("Wider");
  start();
  await screen.findByRole("link");
  expect(sent[2]).toEqual({ requestId: expect.any(String), title: "Wider" });
  expect(sent[2].requestId).not.toBe(sent[0].requestId);
});
it("a second press sends nothing, and an answer that comes after closing is there on return", async () => {
  let answer!: (r: Response) => void;
  answers = [() => new Promise((resolve) => (answer = resolve))];
  const first = show();
  start();
  fireEvent.submit(screen.getByLabelText("Name of the new scene").closest("form")!);
  await waitFor(() => expect(sent).toHaveLength(1));
  first.unmount();
  await act(async () => { answer(made()); await new Promise((r) => setTimeout(r, 20)); });
  show(first.client);
  expect(screen.getByRole("link", { name: /^Open/ })).toBeTruthy();
  expect(sent).toHaveLength(1);
});
