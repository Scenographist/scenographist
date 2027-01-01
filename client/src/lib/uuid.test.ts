import { afterEach, expect, it, vi } from "vitest";
import { createSessionInput } from "@shared/session-api";
import { uuid } from "./uuid";

afterEach(() => vi.unstubAllGlobals());

it("gives an id the server accepts, also where crypto.randomUUID is missing", () => {
  const input = () => ({ operationId: uuid(), projectId: "project-1", sceneId: null, title: "The reveal" });
  expect(createSessionInput.safeParse(input()).success).toBe(true);
  const real = globalThis.crypto;
  vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) });
  const ids = Array.from({ length: 200 }, () => input());
  expect(ids.every((i) => createSessionInput.safeParse(i).success)).toBe(true);
  expect(new Set(ids.map((i) => i.operationId)).size).toBe(200);
});
