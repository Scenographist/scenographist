import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DeleteConversation } from "./delete-conversation";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const chat = { begins: "Fly the ring truss at six metres", id: "chat-1", projectId: "p1", title: "Ring truss", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" };
function mount(answer: () => Response | Promise<Response>) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", fetch);
  const onClose = vi.fn(), onDeleted = vi.fn();
  render(<DeleteConversation chat={chat} onClose={onClose} onDeleted={onDeleted} returnFocus={() => {}} />);
  return { fetch, onClose, onDeleted };
}
const remove = () => fireEvent.click(screen.getByRole("button", { name: "Delete" }));

it("names the conversation, and sends nothing when it is kept", () => {
  const { fetch, onClose } = mount(() => new Response(null, { status: 204 }));
  expect(screen.getByRole("alertdialog", { name: "Delete “Ring truss”?" }).textContent).toContain("cannot be restored");
  expect(screen.getByRole("alertdialog").textContent).toMatch(/Last used .*2026.*It begins: “Fly the ring truss/);
  fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it("deletes once for repeated presses", async () => {
  let answer!: (response: Response) => void;
  const { fetch, onDeleted } = mount(() => new Promise<Response>((resolve) => { answer = resolve; }));
  remove();
  fireEvent.click(screen.getByRole("button", { name: "Deleting…" }));
  answer(new Response(null, { status: 204 }));
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(chat));
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([["/api/chats/chat-1", "DELETE"]]);
});

it("says a refusal left it in place and can be tried again; one already gone counts as deleted", async () => {
  let status = 503;
  const { onDeleted } = mount(() => Response.json({ error: "Synthetic" }, { status }));
  remove();
  expect((await screen.findByRole("alert")).textContent).toContain("still here");
  expect(onDeleted).not.toHaveBeenCalled();
  // Trying again cannot help once the session has ended, so it says what does.
  status = 401;
  remove();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Sign in again"));
  expect(screen.getByRole("alert").textContent).not.toContain("Try again");
  status = 404;
  remove();
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(chat));
});
