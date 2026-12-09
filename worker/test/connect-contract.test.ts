/**
 * #141: the Connect exchange contract (v1) handed to #143/#145/#146, checked
 * against its named synthetic fixture and against the live MCP baseline
 * (token list, last exchange, revocation).
 */
import { describe, expect, it } from "vitest";
import fixture from "../../docs/contracts/connect.v1.fixture.json";
import {
  CONNECT_CONTRACT,
  canExchange,
  connectionFromToken,
  connectionSchema,
  exchangeReceiptSchema,
  importPreviewSchema,
  lastSuccessfulExchange,
  type TokenListRow,
} from "../../shared/connect-contract";
import { CONNECTORS } from "../../client/src/components/connect/catalogue";
import { json, registerUser, requestAs, requestWithBearer, resetDatabase } from "./helpers";
import { createScene } from "./scene-fixtures";

describe("fixture connect-v1-synthetic", () => {
  it("parses under the v1 schemas", () => {
    expect(fixture.contract).toBe(CONNECT_CONTRACT);
    connectionSchema.parse(fixture.speckle.connection);
    importPreviewSchema.parse(fixture.speckle.preview);
    for (const r of fixture.speckle.receipts) exchangeReceiptSchema.parse(r);
    exchangeReceiptSchema.parse(fixture.frozenTake.receipt);
    for (const r of fixture.frozenTake.refusals) exchangeReceiptSchema.parse(r);
  });

  it("carries what the #149 candidate states need: current revision and accepted formats", () => {
    const [stale, format] = fixture.frozenTake.refusals.map((r) => exchangeReceiptSchema.parse(r));
    expect(stale).toMatchObject({ error: "preview_stale", currentRevision: 41 });
    expect(format).toMatchObject({ error: "unsupported_format", requestedFormat: "STEP AP242", acceptedFormats: ["IFC 4", "PDF"] });
    // Refusals never count as the last successful exchange.
    expect(lastSuccessfulExchange([exchangeReceiptSchema.parse(fixture.frozenTake.receipt), stale, format])?.exchangeId).toBe("exc_take_1");
  });

  it("derives the last successful exchange from receipts, skipping refusals", () => {
    const receipts = fixture.speckle.receipts.map((r) => exchangeReceiptSchema.parse(r));
    expect(lastSuccessfulExchange(receipts)).toEqual(fixture.speckle.connection.lastSuccessfulExchange);
    expect(lastSuccessfulExchange(receipts.filter((r) => r.status === "refused"))).toBeNull();
  });

  it("re-importing the same version is recorded as unchanged, with no new revision", () => {
    const [first, again] = fixture.speckle.receipts;
    expect(again.source.versionId).toBe(first.source.versionId);
    expect([first.status, first.revision, again.status, again.revision]).toEqual(["applied", 8, "unchanged", null]);
  });

  it("a revoked connection starts no exchange; its history stays", () => {
    const c = connectionSchema.parse(fixture.speckle.connection);
    expect(canExchange(c, new Date("2026-12-09T11:30:00Z"))).toBe(false);
    expect(canExchange({ ...c, revokedAt: null }, new Date("2026-12-09T11:30:00Z"))).toBe(true);
    expect(canExchange({ revokedAt: null, expiresAt: "2026-12-09T11:00:00.000Z" }, new Date("2026-12-09T11:30:00Z"))).toBe(false);
    expect(fixture.speckle.receipts.at(-1)).toMatchObject({ status: "refused", error: "connection_revoked", revision: null });
    expect(c.lastSuccessfulExchange?.exchangeId).toBe("exc_speckle_2");
  });

  it("refuses what the boundary rules out", () => {
    const preview = fixture.speckle.preview;
    expect(importPreviewSchema.safeParse({ ...preview, source: { ...preview.source, versionId: "" } }).success).toBe(false);
    expect(importPreviewSchema.safeParse({ ...preview, units: { source: "mm", toMetres: 0 } }).success).toBe(false);
    expect(importPreviewSchema.safeParse({ ...preview, contract: "scenographist.connect/v2" }).success).toBe(false);
    expect(exchangeReceiptSchema.safeParse({ ...fixture.frozenTake.receipt, error: "forbidden" }).success).toBe(false);
  });

  it("agrees with the directory catalogue: versioned connectors, Speckle coming in", () => {
    for (const id of ["speckle", "frozen-takes", "google-drive"]) expect(CONNECTORS.find((c) => c.id === id)?.mode).toBe("versioned");
    expect(CONNECTORS.find((c) => c.id === "speckle")).toMatchObject({ direction: "in", group: "venue" });
    expect(CONNECTORS.find((c) => c.id === "frozen-takes")).toMatchObject({ direction: "out", group: "handoff" });
  });
});

describe("MCP baseline mapped onto the contract", () => {
  it("lists the token as a live connection with its last exchange, and revocation ends the next request", async () => {
    await resetDatabase();
    const user = await registerUser("connect-contract@example.test");
    const scene = await createScene(user);
    const created = await requestAs(user, "/api/tokens", json("POST", { label: "Synthetic MCP client", clientKind: "other", access: "read" }));
    const { token } = (await created.json()) as { token: string };
    const call = () =>
      requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_scene", arguments: { sceneId: scene.id } } }));
    expect((await call()).status).toBe(200);

    const list = async () => ((await (await requestAs(user, "/api/tokens")).json()) as TokenListRow[]).map(connectionFromToken);
    const [live] = await list();
    connectionSchema.parse(live);
    expect(live).toMatchObject({ connector: "mcp", mode: "live", direction: "out", access: "read", revokedAt: null });
    expect(live.lastSuccessfulExchange?.at).toBeTruthy();
    expect(canExchange(live)).toBe(true);

    expect((await requestAs(user, `/api/tokens/${live.connectionId}`, { method: "DELETE" })).status).toBe(204);
    const [revoked] = await list();
    expect(canExchange(revoked)).toBe(false);
    expect(revoked.lastSuccessfulExchange).toEqual(live.lastSuccessfulExchange);
    expect((await call()).status).toBe(401);
  });
});
