import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PackageReceipts } from "./package-receipts";
import { recordedStates, usePackageReceipts, type JudgedClaim, type ReceiptDetail } from "./receipt-data";

// #559, #543, #140: replies shaped as docs/package-receipts.md states them.
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const sha = (c: string) => c.repeat(64);
const receipt = (sequence = 1, recipient = "Synthetic rigging house"): ReceiptDetail["receipt"] => ({
  format: "scenographist.package-receipt/1", packageId: "exp_1", sequence, issuedAt: "2026-12-24T09:00:00.000Z", recipient, purpose: "Load check",
  receiver: { application: "Vectorworks", version: "2026", environment: "macOS 15" }, requires: [],
  source: { sceneId: "s1", revision: 4, take: { id: "t1", number: 1, name: "Opening night", sha256: sha("a") } },
  writer: { release: "r1", profile: null, settingsSha256: sha("b") }, pack: "stage", target: null, units: "scene in metres",
  files: [{ path: "rig.mvr", writer: "mvr", bytes: 10, sha256: sha("c"), format: "MVR 1.6", units: "mm", fidelity: "exact" }],
  limitations: ["Textures are not written"], receiverResult: "not run", productionApproval: "not given",
});
const claim = (over: Partial<JudgedClaim["request"]> = {}, state: JudgedClaim["state"] = "current", reasons: string[] = []): JudgedClaim => ({
  request: { aspect: "geometry", files: ["rig.mvr"], receiver: { application: "Vectorworks", version: "2026", environment: "macOS 15" }, test: "Opened and measured", result: "passed", observedLoss: "None", evidence: "software", reviewer: "Synthetic reviewer", ...over },
  recordedAt: "2026-12-24T10:00:00.000Z", state, reasons,
});
const detail = (over: Partial<ReceiptDetail> = {}): ReceiptDetail => ({ receipt: receipt(), digest: sha("d"), revoked: null, problems: [], state: "current", claims: [], ...over });
const row = (d: ReceiptDetail) => ({ sequence: d.receipt.sequence, digest: d.digest, issuedAt: d.receipt.issuedAt, recipient: d.receipt.recipient, purpose: d.receipt.purpose, revoked: d.revoked });

/** A server holding these receipts; `route` false is a Worker without them. */
function show({ held = [] as ReceiptDetail[], route = true, fromTake = true, refuse = "" } = {}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (!route) return Response.json({ error: "Not found" }, { status: 404 });
    if (method === "POST" && refuse) return Response.json({ error: refuse }, { status: 409 });
    if (method === "POST" && url.endsWith("/claims")) { held[0] = { ...held[0], claims: [...held[0].claims, claim(body)] }; return Response.json(held[0].claims.at(-1), { status: 201 }); }
    if (method === "POST" && url.endsWith("/revoke")) { held[0] = { ...held[0], state: "revoked", revoked: { at: "2026-12-24T11:00:00.000Z", reason: body.reason } }; return Response.json({ sequence: 1, revoked: held[0].revoked }); }
    if (method === "POST") {
      const same = held.find((d) => d.receipt.recipient === body.recipient);
      if (same) return Response.json({ ...same, reprint: true });
      const made = detail({ receipt: { ...receipt(held.length + 1, body.recipient), purpose: body.purpose, receiver: body.receiver ?? null } });
      held.push(made);
      return Response.json({ receipt: made.receipt, digest: made.digest, reprint: false }, { status: 201 });
    }
    const n = /receipts\/(\d+)$/.exec(url)?.[1];
    return n ? Response.json(held[Number(n) - 1]) : Response.json({ latest: held.length || null, receipts: held.map(row) });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Sheet() { return <PackageReceipts packageId="exp_1" fromTake={fromTake} receipts={usePackageReceipts("exp_1", fromTake)} />; }
  render(<QueryClientProvider client={client}><Sheet /></QueryClientProvider>);
  return { calls, posts: () => calls.filter((c) => c.method === "POST") };
}
const type = (form: HTMLElement, label: RegExp, value: string) => fireEvent.change(within(form).getByLabelText(label), { target: { value } });

describe("a package's receipt", () => {
  it("is honest on a server without receipts, and for a live package asks nothing", async () => {
    show({ route: false });
    expect((await screen.findByTestId("receipts-unavailable")).textContent).toContain("not available on this server yet");
    expect(screen.queryByRole("form")).toBeNull();
    cleanup();
    const { calls } = show({ fromTake: false });
    expect(screen.getByText(/A receipt needs a package made from a saved take/)).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it("is issued once, then shows digest, recipient, unsupported items and that nothing was checked", async () => {
    const { posts } = show();
    const form = await screen.findByRole("form", { name: "Issue a receipt" });
    type(form, /^Recipient/, " Synthetic rigging house "); type(form, /^Purpose/, "Load check");
    fireEvent.submit(form);
    fireEvent.submit(form);
    const shown = await screen.findByTestId("package-receipt");
    expect(posts()).toEqual([{ method: "POST", url: "/api/exports/exp_1/receipts", body: { recipient: "Synthetic rigging house", purpose: "Load check" } }]);
    expect(within(shown).getByTestId("receipt-digest").textContent).toBe(`sha256 ${sha("d")}`);
    expect(within(shown).getByTestId("receipt-recipient").textContent).toBe("Synthetic rigging house");
    expect(within(shown).getByTestId("receipt-receiver").textContent).toBe("Not stated");
    expect(within(shown).getByTestId("receipt-unsupported").textContent).toBe("Textures are not written");
    expect(within(shown).getByTestId("receipt-differences").textContent).toContain("None recorded, because no check");
    expect(within(shown).getByTestId("receipt-disposition").textContent).toBe("Receiver result not recorded · production approval not given");
  });

  it("keeps what was typed when the server refuses, and says why", async () => {
    show({ refuse: "No receipt: rig.mvr is no longer stored. Export again." });
    const form = await screen.findByRole("form", { name: "Issue a receipt" });
    type(form, /^Recipient/, "Synthetic rigging house"); type(form, /^Purpose/, "Load check");
    fireEvent.submit(form);
    expect((await within(form).findByRole("alert")).textContent).toBe("No receipt: rig.mvr is no longer stored. Export again.");
    expect(within(form).getByLabelText(/^Recipient/)).toHaveProperty("value", "Synthetic rigging house");
  });

  it("says a repeated request changed nothing", async () => {
    show({ held: [detail()] });
    await screen.findByTestId("package-receipt");
    const form = screen.getByRole("form", { name: "Issue a receipt", hidden: true });
    type(form, /^Recipient/, "Synthetic rigging house"); type(form, /^Purpose/, "Load check");
    fireEvent.submit(form);
    expect(await screen.findByText("Nothing has changed since receipt 1, so no new one was issued.")).toBeTruthy();
  });

  it("records a check with its files and receiver, and then a revocation", async () => {
    const { posts } = show({ held: [detail()] });
    await screen.findByTestId("package-receipt");
    const form = screen.getByRole("form", { name: "Record a check", hidden: true });
    type(form, /^Program it was opened in/, "Vectorworks"); type(form, /^Program version/, "2026"); type(form, /^Operating system/, "macOS 15");
    type(form, /^Checked by/, "Synthetic reviewer"); type(form, /^Test/, "Opened and measured"); type(form, /^Differences/, "None");
    fireEvent.click(within(form).getByRole("checkbox", { name: "rig.mvr", hidden: true }));
    fireEvent.submit(form);
    const checks = await screen.findByRole("list", { name: "Recorded checks" });
    expect(checks.textContent).toContain("geometry passed · Vectorworks 2026 on macOS 15 · software · Synthetic reviewer");
    expect(posts()[0]).toMatchObject({ url: "/api/exports/exp_1/receipts/1/claims", body: { files: ["rig.mvr"], result: "passed", observedLoss: "None" } });
    const revoke = screen.getByRole("form", { name: "Revoke this receipt", hidden: true });
    type(revoke, /^Reason/, "Wrong take");
    fireEvent.submit(revoke);
    expect(await screen.findByText(/Wrong take\. A copy already delivered cannot be recalled/)).toBeTruthy();
    expect(screen.getByText("Revoked", { exact: true })).toBeTruthy();
    // A revoked receipt takes no more checks.
    await waitFor(() => expect(screen.queryByRole("form", { name: "Record a check", hidden: true })).toBeNull());
  });

  it("shows stored files that changed, and an older receipt when it is chosen", async () => {
    show({ held: [detail(), detail({ receipt: receipt(2, "Synthetic venue"), state: "held", problems: ["rig.mvr: contents differ from the receipt"] })] });
    expect((await screen.findByTestId("receipt-problems")).textContent).toBe("rig.mvr: contents differ from the receipt");
    fireEvent.change(screen.getByRole("combobox", { name: "Show" }), { target: { value: "1" } });
    await waitFor(() => expect(screen.getByTestId("receipt-recipient").textContent).toBe("Synthetic rigging house"));
    expect(screen.queryByTestId("receipt-problems")).toBeNull();
  });
});

describe("what the delivery states may say", () => {
  it("nothing without a recorded check", () => {
    expect(recordedStates(undefined)).toBeNull();
    expect(recordedStates(detail())).toBeNull();
  });
  it("quotes the check, and never calls a failed one opened", () => {
    const passed = recordedStates(detail({ claims: [claim()] }))!;
    expect([passed.checked.state, passed.opened.state]).toEqual(["recorded", "recorded"]);
    expect(passed.opened.text).toBe("Opened in Vectorworks 2026 on macOS 15, as the recorded check states");
    const failed = recordedStates(detail({ claims: [claim(), claim({ aspect: "lights", result: "failed" })] }))!;
    expect(failed.checked.state).toBe("failed");
    expect(recordedStates(detail({ claims: [claim({ result: "failed" })] }))!.opened.state).toBe("not-yet");
    expect(recordedStates(detail({ claims: [claim({ result: "inconclusive" })] }))!.checked.state).toBe("not-yet");
  });
  it("drops a check that expired, or whose receipt was revoked or no longer matches", () => {
    const gone = [
      detail({ claims: [claim({}, "expired", ["rig.mvr changed"])] }),
      detail({ state: "revoked", claims: [claim({}, "suspended")] }),
      detail({ state: "held", claims: [claim({}, "suspended")] }),
    ].map((d) => recordedStates(d)!);
    for (const said of gone) expect([said.checked.state, said.opened.state]).toEqual(["not-yet", "not-yet"]);
    expect(gone.map((s) => s.checked.text.split("· ")[1])).toEqual(["rig.mvr changed", "the receipt was revoked", "the stored files no longer match the receipt"]);
  });
});
