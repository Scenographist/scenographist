// #138: the Idempotency-Key is minted without crypto.randomUUID too, which
// browsers expose only in secure contexts (a review opened over plain HTTP on
// a local network address).
import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { newKey, useSubmissionKey } from "./submission-key";

const WORKER_KEY = /^[A-Za-z0-9_-]{8,100}$/;
afterEach(() => vi.restoreAllMocks());

it("mints keys the Worker accepts with or without crypto.randomUUID", () => {
  expect(newKey()).toMatch(WORKER_KEY);
  Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
  try {
    const a = newKey(), b = newKey();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).toMatch(WORKER_KEY);
    expect(b).not.toBe(a);
    const { result } = renderHook(() => useSubmissionKey());
    const key = result.current.keyFor("stop-arrival", "Too dark");
    expect(result.current.keyFor("stop-arrival", "Too dark")).toBe(key);
    expect(result.current.keyFor("stop-arrival", "Too dark here")).not.toBe(key);
  } finally {
    delete (crypto as { randomUUID?: unknown }).randomUUID;
  }
  expect(typeof crypto.randomUUID).toBe("function");
});
