import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/errors";
import { assertProvider, isProviderId, providers, type ProviderEntry } from "../services/providers";

describe("provider register", () => {
  it("gives every entry a valid status, an ISO date and a docs heading", () => {
    for (const [id, entry] of Object.entries(providers) as [string, ProviderEntry][]) {
      expect(["confirmed", "unconfirmed", "blocked"], id).toContain(entry.termsStatus);
      expect(entry.checkedOn, id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(entry.checkedOn)), id).toBe(false);
      expect(entry.doc.length, id).toBeGreaterThan(0);
    }
    expect(isProviderId("meshy")).toBe(true);
    expect(isProviderId("zoo")).toBe(false);
  });

  it("throws a 503 ApiError for a blocked entry and not for a confirmed one", () => {
    const register: Record<string, ProviderEntry> = {
      blocked: { termsStatus: "blocked", checkedOn: "2026-12-04", doc: "Blocked" },
      confirmed: { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "Confirmed" },
      pending: { termsStatus: "unconfirmed", checkedOn: "2026-12-04", doc: "Pending" },
      legacy: { termsStatus: "unconfirmed", checkedOn: "2026-12-04", doc: "Legacy", shipped: true },
    };
    let error: unknown;
    try {
      assertProvider("blocked", register);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(503);
    expect(() => assertProvider("confirmed", register)).not.toThrow();
    // A new provider must be confirmed; a shipped one runs until blocked.
    expect(() => assertProvider("pending", register)).toThrow(ApiError);
    expect(() => assertProvider("legacy", register)).not.toThrow();
    expect(() => assertProvider("unknown", register)).toThrow(ApiError);
  });

  it("keeps Meshy running while unconfirmed", () => {
    expect(() => assertProvider("meshy")).not.toThrow();
  });
});
