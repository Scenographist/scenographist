import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { DeliveryStates } from "./ExportDialog";
import { PackageValidation, validatedState } from "./package-validation";
import { recordedStates, type ReceiptsRead } from "./receipt-data";
import type { PackageStatus, ValidationSummary } from "./types";
import type { Scene } from "@shared/scene";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const summary = (state: ValidationSummary["state"], passed = 0): ValidationSummary => ({ state, required: 2, passed, tools: passed ? ["Checker 1.0"] : [] });

it("says independently validated for that one state only", () => {
  expect(validatedState(summary("validated", 2))).toMatchObject({ mark: "✓", state: "recorded", text: "Independently validated · all 2 required files passed in Checker 1.0" });
  for (const other of [summary("partial", 1), summary("failed", 1), summary("not-yet"), undefined, null])
    expect(validatedState(other)?.text ?? "").not.toMatch(/^Independently validated/);
});

it("never shows a check a person typed as a tool result", () => {
  const claim = { recordedAt: "2026-01-01T00:00:00.000Z", state: "current", reasons: [], request: { aspect: "geometry", files: ["a"], result: "passed", evidence: "software", reviewer: "R", test: "t", observedLoss: "None", receiver: { application: "Viewer", version: "1", environment: "x" } } };
  const issued = { latest: 1, receipts: [{ sequence: 1 }] };
  const receipts = { enabled: true, list: { data: issued, isError: false }, issued, sequence: 1, detail: { isError: false, data: { state: "current", receipt: { sequence: 1 }, claims: [claim] } } } as unknown as ReceiptsRead;
  const scene = { settings: {}, bounds: { width: 1, depth: 1, height: 1 } } as unknown as Scene;
  const show = (validation: ValidationSummary) => <DeliveryStates scene={scene} receipts={receipts} status={{ id: "exp_1", status: "succeeded", files: [], validation } as unknown as PackageStatus} />;
  const { rerender } = render(show(summary("not-yet")));
  const line = () => screen.getByTestId("delivery-validated");
  expect([line().dataset.source, line().textContent]).toEqual(["person", expect.stringContaining("Typed in by a person. Not independently validated.")]);
  rerender(show(summary("validated", 2)));
  expect([line().dataset.source, line().textContent]).toEqual(["tool", "✓ Independently validated · all 2 required files passed in Checker 1.0"]);
});

it("says when the recipient typed it, and that nobody checked who they are", () => {
  const request = { aspect: "geometry", files: ["a"], result: "passed", evidence: "software", reviewer: "R", test: "t", observedLoss: "None", receiver: { application: "Viewer", version: "1", environment: "x" } };
  const issued = { latest: 1, receipts: [{ sequence: 1 }] };
  const read = (source: string) => recordedStates({ enabled: true, list: { data: issued, isError: false }, issued, sequence: 1, detail: { isError: false, data: { state: "current", receipt: { sequence: 1 }, claims: [{ request, source, state: "current", reasons: [] }] } } } as unknown as ReceiptsRead)!.checked.text;
  expect(read("recipient")).toContain("by R, sent by the recipient");
  expect(read("owner")).not.toContain("recipient");
});

const view = (answer: () => Response) => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${url}`); return init?.method === "POST" ? Response.json({}, { status: 202 }) : answer(); }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PackageValidation packageId="exp_1" /></QueryClientProvider>);
  return calls;
};

it("shows what was expected and found, and asks for a check", async () => {
  const calls = view(() => Response.json({ available: true, request: null, summary: summary("failed"), lapsed: 1, results: [{ source: "tool", id: "v1", path: "scene.glb", tool: "Checker", toolVersion: "1.0", result: "failed", ranAt: "2026-01-01T00:00:00.000Z", checks: [{ name: "Errors", expected: 0, observed: 3 }] }] }));
  expect((await screen.findByRole("row", { name: "Errors 0 3" }))).toBeTruthy();
  expect(screen.getByTestId("package-validation").textContent).toContain("1 earlier result is about files that have changed since");
  fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
  await waitFor(() => expect(calls).toContain("POST /api/exports/exp_1/validation"));
});

it("shows nothing where no checker is set up", async () => {
  const calls = view(() => Response.json({ available: false, request: null, summary: summary("not-yet"), lapsed: 0, results: [] }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(screen.queryByTestId("package-validation")).toBeNull();
});
