import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PackageReceipts } from "./package-receipts";
import { recordedStates, usePackageReceipts, type JudgedClaim, type ReceiptDetail, type ReceiptsRead } from "./receipt-data";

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
function show({ held = [] as ReceiptDetail[], route = true, fromTake = true, refuse = "", wait = undefined as Promise<void> | undefined } = {}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (!route) return Response.json({ error: "Not found" }, { status: 404 });
    if (method === "POST") await wait;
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  function Sheet() { return <PackageReceipts packageId="exp_1" take={fromTake ? { id: "t1", number: 1, name: "Opening night", revision: 4, available: true, recorded: true } : null} receipts={usePackageReceipts("exp_1", fromTake)} />; }
  const ui = (open: boolean) => <QueryClientProvider client={client}>{open && <Sheet />}</QueryClientProvider>;
  const view = render(ui(true));
  return { close: () => view.rerender(ui(false)), reopen: () => view.rerender(ui(true)), calls, posts: () => calls.filter((c) => c.method === "POST") };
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

  it("sends the rights as typed, and shows them as stated and not checked", async () => {
    const { posts } = show();
    const form = await screen.findByRole("form", { name: "Issue a receipt" });
    type(form, /^Recipient/, "Synthetic venue"); type(form, /^Purpose/, "Load check"); type(form, /^Rights end on/, "2099-06-30");
    fireEvent.submit(form);
    await waitFor(() => expect(posts()).toHaveLength(1));
    // A date without words goes to the server, which refuses it, rather than being dropped here.
    expect(posts()[0].body).toMatchObject({ rights: [{ statement: "", validUntil: "2099-06-30" }] });
    cleanup();
    show({ held: [detail({ receipt: { ...receipt(), rights: [{ files: ["rig.mvr"], statement: "Licence 12", validUntil: "2099-06-30" }] } })] });
    expect((await screen.findByTestId("receipt-rights")).textContent).toBe("Licence 12 · until 2099-06-30 · as stated, not checked");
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

describe("a receipt form and the sheet around it", () => {
  const fill = (form: HTMLElement) => {
    type(form, /^Program it was opened in/, "Vectorworks"); type(form, /^Program version/, "2026"); type(form, /^Operating system/, "macOS 15");
    type(form, /^Checked by/, "Synthetic reviewer"); type(form, /^Test/, "Opened and measured"); type(form, /^Differences/, "None");
    fireEvent.click(within(form).getByRole("checkbox", { name: "rig.mvr", hidden: true }));
  };
  const check = () => screen.findByRole("form", { name: "Record a check", hidden: true });

  it("shows a check that was still being sent when the sheet closed, and sends it once", async () => {
    let answer = () => {};
    const s = show({ held: [detail()], wait: new Promise<void>((done) => { answer = done; }) });
    fill(await check());
    fireEvent.submit(await check());
    await waitFor(() => expect(s.posts()).toHaveLength(1));
    s.close();
    s.reopen();
    const again = await check();
    expect(within(again).getByRole("button", { hidden: true })).toHaveProperty("disabled", true);
    fireEvent.submit(again);
    answer();
    expect((await screen.findByRole("list", { name: "Recorded checks" })).textContent).toContain("geometry passed");
    expect(s.posts()).toHaveLength(1);
    // Accepted, so nothing is left to send twice.
    await waitFor(() => expect(screen.getByLabelText(/^Checked by/)).toHaveProperty("value", ""));
    expect(screen.getByRole("checkbox", { name: "rig.mvr", hidden: true })).toHaveProperty("checked", false);
  });

  it("reads the receipt again when a check was accepted while the sheet was closed", async () => {
    let answer = () => {};
    const s = show({ held: [detail()], wait: new Promise<void>((done) => { answer = done; }) });
    fill(await check());
    fireEvent.submit(await check());
    await waitFor(() => expect(s.posts()).toHaveLength(1));
    s.close();
    answer();
    await new Promise((r) => setTimeout(r, 20));
    s.reopen();
    expect((await screen.findByRole("list", { name: "Recorded checks" })).textContent).toContain("geometry passed");
  });

  it("keeps typed text through closing and through another receipt, each with its own", async () => {
    const s = show({ held: [detail(), detail({ receipt: receipt(2, "Synthetic venue") })] });
    fill(await check());
    fireEvent.change(within(await check()).getByLabelText(/^Result/), { target: { value: "failed" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Show" }), { target: { value: "1" } });
    await waitFor(() => expect(screen.getByTestId("receipt-recipient").textContent).toBe("Synthetic rigging house"));
    expect(within(await check()).getByLabelText(/^Checked by/)).toHaveProperty("value", "");
    s.close();
    s.reopen();
    const form = await check();
    expect(screen.getByTestId("receipt-recipient").textContent).toBe("Synthetic venue");
    expect(within(form).getByLabelText(/^Checked by/)).toHaveProperty("value", "Synthetic reviewer");
    expect(within(form).getByLabelText(/^Result/)).toHaveProperty("value", "failed");
    expect(within(form).getByRole("checkbox", { name: "rig.mvr", hidden: true })).toHaveProperty("checked", true);
  });
});

describe("what the delivery states may say", () => {
  const read = (d: ReceiptDetail | undefined, over: Partial<ReceiptsRead> = {}): ReceiptsRead => {
    const list = { latest: d ? 1 : null, receipts: d ? [row(d)] : [] };
    return { enabled: true, list: { data: list, isError: false }, issued: list, detail: { data: d, isError: false }, sequence: d ? 1 : null, ...over };
  };
  it("nothing without a recorded check", () => {
    expect(recordedStates(read(undefined))).toBeNull();
    expect(recordedStates(read(detail()))).toBeNull();
    expect(recordedStates(read(undefined, { enabled: false }))).toBeNull();
    expect(recordedStates(read(undefined, { list: { data: "unavailable", isError: false }, issued: null }))).toBeNull();
  });
  it("does not say nothing was checked while another receipt may hold a check, or before receipts are read", () => {
    const two = { latest: 2, receipts: [row(detail()), row(detail({ receipt: receipt(2) }))] };
    const other = recordedStates(read(detail({ receipt: receipt(2) }), { list: { data: two, isError: false }, issued: two, sequence: 2 }))!;
    expect(other.checked.text).toBe("No check is recorded on receipt 2 · other receipts of this package may hold one");
    expect(other.opened.text).toContain("other receipts of this package may");
    const expired = recordedStates(read(detail({ claims: [claim({}, "expired", ["rig.mvr changed"])] }), { list: { data: two, isError: false }, issued: two }))!;
    expect(expired.checked.text).toBe("No check on receipt 1 holds now · rig.mvr changed");
    const loading = [read(undefined, { list: { isError: false }, issued: null }), read(detail(), { detail: { isError: false } })];
    expect(loading.map((r) => recordedStates(r)!.checked.text)).toEqual(Array(2).fill("Not known whether a check is recorded · reading receipts"));
    const unread = [read(undefined, { list: { isError: true }, issued: null }), read(detail(), { detail: { isError: true } })];
    expect(unread.map((r) => recordedStates(r)!.checked.text)).toEqual(Array(2).fill("Not known whether a check is recorded · receipts could not be read"));
  });
  it("quotes the check, and never calls a failed one opened", () => {
    const passed = recordedStates(read(detail({ claims: [claim()] })))!;
    expect([passed.checked.state, passed.opened.state]).toEqual(["recorded", "recorded"]);
    expect(passed.opened.text).toBe("Opened in Vectorworks 2026 on macOS 15, as the recorded check states");
    const failed = recordedStates(read(detail({ claims: [claim(), claim({ aspect: "lights", result: "failed" })] })))!;
    expect(failed.checked.state).toBe("failed");
    expect(recordedStates(read(detail({ claims: [claim({ result: "failed" })] })))!.opened.state).toBe("not-yet");
    expect(recordedStates(read(detail({ claims: [claim({ result: "inconclusive" })] })))!.checked.state).toBe("not-yet");
  });
  it("drops a check that expired, or whose receipt was revoked or no longer matches", () => {
    const gone = [
      detail({ claims: [claim({}, "expired", ["rig.mvr changed"])] }),
      detail({ state: "revoked", claims: [claim({}, "suspended")] }),
      detail({ state: "held", claims: [claim({}, "suspended")] }),
    ].map((d) => recordedStates(read(d))!);
    for (const said of gone) expect([said.checked.state, said.opened.state]).toEqual(["not-yet", "not-yet"]);
    expect(gone.map((s) => s.checked.text.split("· ")[1])).toEqual(["rig.mvr changed", "the receipt was revoked", "the stored files no longer match the receipt"]);
  });
});
