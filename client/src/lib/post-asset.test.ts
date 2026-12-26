import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "./queryClient";
import { postAsset } from "./post-asset";
import { uploadBlob } from "@/components/lens/common";

const image = new Blob([new Uint8Array([1])], { type: "image/png" });
afterEach(() => { queryClient.clear(); vi.unstubAllGlobals(); });
const reply = (body: unknown, status: number) => {
  const sent = vi.fn(async (_url: string, _init: RequestInit) => Response.json(body, { status }));
  vi.stubGlobal("fetch", sent);
  return { headers: () => new Headers(sent.mock.calls[0][1].headers) };
};

it("names the account the page shows with the file", async () => {
  queryClient.setQueryData(["/api/auth/user"], { id: "account-a" });
  const sent = reply({ key: "users/a/x.png" }, 201);
  expect((await postAsset(image, "image/png")).status).toBe(201);
  expect(sent.headers().get("X-Shown-Account")).toBe("account-a");
  expect(sent.headers().get("Content-Type")).toBe("image/png");
});
it("names no account before one is known", async () => {
  const sent = reply({ key: "users/a/x.png" }, 201);
  await postAsset(image, "image/png");
  expect(sent.headers().has("X-Shown-Account")).toBe(false);
});
it("gives the Worker's reason when the browser is signed in to another account", async () => {
  queryClient.setQueryData(["/api/auth/user"], { id: "account-a" });
  reply({ error: "This browser is now signed in to another account. Nothing was saved." }, 401);
  await expect(uploadBlob(image, "image/png")).rejects.toThrow("signed in to another account");
});
