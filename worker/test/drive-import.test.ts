/**
 * #146: selected-file import boundary, with fake Picker and Drive responses
 * (docs/contracts/drive-selection.v1.fixture.json). No Google call is made.
 */
import { describe, expect, it } from "vitest";
import fixture from "../../docs/contracts/drive-selection.v1.fixture.json";
import { exchangeReceiptSchema, lastSuccessfulExchange, type ExchangeReceipt } from "../../shared/connect-contract";
import { CONNECTORS } from "../../client/src/components/connect/catalogue";
import {
  DRIVE_IMPORT_ENABLED,
  DRIVE_SCOPE,
  SELECTION_TTL_MS,
  importSelectedFile,
  lastImport,
  selectionFromPicker,
  type ProjectFileSink,
  type DriveClient,
  type DriveFileMeta,
} from "../services/drive-import";
import { registerUser, requestAs, resetDatabase } from "./helpers";

const { ownerId, projectId } = fixture;
const T0 = new Date("2026-12-09T12:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

type Stored = DriveFileMeta & { content: string };
/** A fake Drive holding the fixture folder; it records every call by file id. */
function fakeDrive(files: Stored[]) {
  const calls: string[] = [];
  const find = (id: string) => {
    const f = files.find((x) => x.id === id);
    if (!f) throw new Error("404 File not found");
    return f;
  };
  const client: DriveClient = {
    async getFile(id) {
      calls.push(`get:${id}`);
      const { content: _c, ...meta } = find(id);
      return meta;
    },
    async download(id) {
      calls.push(`download:${id}`);
      return new TextEncoder().encode(find(id).content);
    },
    async exportFile(id, mimeType) {
      calls.push(`export:${id}:${mimeType}`);
      return new TextEncoder().encode(find(id).content);
    },
  };
  // A real Drive would also have list/search; the boundary must not need them.
  Object.assign(client, {
    list: () => {
      throw new Error("folder listing must never be called");
    },
  });
  return { client, calls, files };
}
/** Stands in for project Files: ids are the SHA-256 of the bytes, as in POST /api/projects/:id/files. */
const sha256 = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
function fakeSink() {
  const attached: { name: string; mimeType: string; text: string; versionId: string; fileId: string }[] = [];
  const sink: ProjectFileSink = {
    async put(input) {
      const fileId = await sha256(input.bytes);
      attached.push({ name: input.name, mimeType: input.contentType, text: new TextDecoder().decode(input.bytes), versionId: input.source.versionId, fileId });
      return { fileId };
    },
    async has({ fileId }) {
      return attached.some((a) => a.fileId === fileId);
    },
  };
  return { sink, attached };
}
const folder = () => [{ ...fixture.files.selected }, { ...fixture.files.unselected }] as Stored[];
const pick = (now = T0) => {
  const r = selectionFromPicker(fixture.picker, { selectionId: "sel_synthetic_1", ownerId, projectId, now });
  if (!r.ok) throw new Error(r.error);
  return r.selection;
};

let n = 0;
const run = (drive: ReturnType<typeof fakeDrive>, sink: ProjectFileSink, fileId: string, previous: ExchangeReceipt[] = [], now = later(60_000), selection = pick()) =>
  importSelectedFile({ selection, fileId, ownerId, projectId, connectionId: "conn_drive_1", connection: { revokedAt: null, expiresAt: null }, exchangeId: `exc_drive_${++n}`, client: drive.client, sink, previous, now });

describe("selected-file import (fixture drive-selected-vs-unselected)", () => {
  it("accepts the one explicitly selected file and records its version and import time", async () => {
    const drive = fakeDrive(folder()), { sink, attached } = fakeSink();
    const r = await run(drive, sink, fixture.files.selected.id);
    if (!r.ok) throw new Error(r.error);
    exchangeReceiptSchema.parse(r.receipt);
    expect(r.receipt).toMatchObject({
      connector: "google-drive",
      direction: "in",
      status: "applied",
      scope: { projectId, sceneId: null },
      ownerId,
      source: { system: "google-drive", modelId: fixture.files.selected.id, versionId: "v:41", label: "Venue brief — Hall B", createdAt: "2026-12-08T16:00:00.000Z" },
      at: later(60_000).toISOString(),
    });
    // A #134 draft refers to it as {kind:"file", fileId} (#218).
    const fileId = await sha256(new TextEncoder().encode(fixture.files.selected.content));
    // Exactly the strict #218 draft reference; the name travels separately.
    expect(r.reference).toStrictEqual({ kind: "file", fileId });
    expect(r.name).toBe("Venue brief — Hall B");
    expect(fileId).toMatch(/^[0-9a-f]{64}$/);
    expect(attached).toEqual([{ name: "Venue brief — Hall B", mimeType: "application/pdf", text: fixture.files.selected.content, versionId: "v:41", fileId }]);
    const selectedId = fixture.files.selected.id;
    expect(drive.calls).toEqual([`get:${selectedId}`, `export:${selectedId}:application/pdf`, `get:${selectedId}`]);
  });

  it("never fetches the unselected file in the same folder, not even its metadata", async () => {
    const drive = fakeDrive(folder()), { sink, attached } = fakeSink();
    expect(pick().fileIds).toEqual([fixture.files.selected.id]);
    const r = await run(drive, sink, fixture.files.unselected.id);
    expect(r).toEqual({ ok: false, error: "not_selected", status: 404 });
    expect(drive.calls).toEqual([]);
    expect(attached).toEqual([]);
    // Importing everything that was picked still touches only the selected id.
    for (const id of pick().fileIds) await run(drive, sink, id);
    expect(drive.calls.some((c) => c.includes(fixture.files.unselected.id))).toBe(false);
    expect(JSON.stringify(attached)).not.toContain("PRIVATE-UNSELECTED-CONTENT");
  });

  it("refuses an expired selection before any Drive call", async () => {
    const drive = fakeDrive(folder()), { sink } = fakeSink();
    expect(await run(drive, sink, fixture.files.selected.id, [], later(SELECTION_TTL_MS))).toEqual({ ok: false, error: "selection_expired", status: 410 });
    expect(await run(drive, sink, fixture.files.selected.id, [], later(SELECTION_TTL_MS - 1))).toMatchObject({ ok: true });
    expect(drive.calls.filter((c) => c.startsWith("get:"))).toHaveLength(2);
  });

  it("refuses a selection used by another user or for another project", async () => {
    const drive = fakeDrive(folder()), { sink } = fakeSink();
    const other = { ...pick(), ownerId: "usr_synthetic_other" };
    expect(await run(drive, sink, fixture.files.selected.id, [], later(1000), other)).toEqual({ ok: false, error: "not_owner", status: 404 });
    const elsewhere = { ...pick(), projectId: "prj_synthetic_other" };
    expect(await run(drive, sink, fixture.files.selected.id, [], later(1000), elsewhere)).toEqual({ ok: false, error: "not_owner", status: 404 });
    expect(drive.calls).toEqual([]);
  });

  it("keeps the source version and last import time stable across a re-import, and moves them only on a new version", async () => {
    const drive = fakeDrive(folder()), { sink, attached } = fakeSink();
    const id = fixture.files.selected.id;
    const first = await run(drive, sink, id, [], later(60_000));
    if (!first.ok) throw new Error(first.error);
    const receipts = [first.receipt];
    const firstImport = lastImport(receipts, id);
    expect(firstImport).toEqual({ versionId: "v:41", importedAt: later(60_000).toISOString(), exchangeId: first.receipt.exchangeId });

    const again = await run(drive, sink, id, receipts, later(120_000));
    if (!again.ok) throw new Error(again.error);
    receipts.push(again.receipt);
    expect(again.receipt).toMatchObject({ status: "unchanged", source: { versionId: "v:41" } });
    expect(again.reference).toBeNull();
    expect(lastImport(receipts, id)).toEqual(firstImport);
    expect(attached).toHaveLength(1);
    expect(drive.calls.filter((c) => c.startsWith("export:"))).toHaveLength(1);
    // The Connect directory's last exchange still moves: the check succeeded.
    expect(lastSuccessfulExchange(receipts)?.at).toBe(later(120_000).toISOString());

    drive.files[0] = { ...drive.files[0], version: "42", modifiedTime: "2026-12-09T12:01:30.000Z", content: "Hall B, revised." };
    const changed = await run(drive, sink, id, receipts, later(180_000));
    if (!changed.ok) throw new Error(changed.error);
    receipts.push(changed.receipt);
    expect(lastImport(receipts, id)).toMatchObject({ versionId: "v:42", importedAt: later(180_000).toISOString() });
    expect(attached.map((a) => a.versionId)).toEqual(["v:41", "v:42"]);
  });

  it("an export that fails after metadata is a refused source_unavailable receipt; nothing is attached", async () => {
    const drive = fakeDrive(folder()), { sink, attached } = fakeSink();
    drive.client.exportFile = async () => { throw new Error("500 internalError"); };
    const r = await run(drive, sink, fixture.files.selected.id);
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt).toMatchObject({ status: "refused", error: "source_unavailable", source: { versionId: "v:41" }, revision: null });
    expect(r.reference).toBeNull();
    expect(attached).toHaveLength(0);
    expect(lastImport([r.receipt], fixture.files.selected.id)).toBeNull();
  });

  it("keeps the previous import when a Doc changes during export and accepts a stable retry", async () => {
    const drive = fakeDrive(folder()), { sink, attached } = fakeSink();
    const id = fixture.files.selected.id;
    const first = await run(drive, sink, id);
    if (!first.ok) throw new Error(first.error);
    const receipts = [first.receipt];
    const before = lastImport(receipts, id);
    drive.files[0] = { ...drive.files[0], version: "42", content: "Revised venue brief" };

    const exportFile = drive.client.exportFile;
    drive.client.exportFile = (fileId, mimeType) => {
      drive.files[0] = { ...drive.files[0], version: "43", content: "Latest venue brief" };
      return exportFile(fileId, mimeType);
    };
    const changed = await run(drive, sink, id, receipts, later(120_000));
    if (!changed.ok) throw new Error(changed.error);
    receipts.push(changed.receipt);
    expect(changed).toMatchObject({ reference: null, receipt: { status: "refused", error: "source_unavailable", source: { versionId: "v:42" } } });
    expect(attached).toHaveLength(1);
    expect(lastImport(receipts, id)).toEqual(before);
    expect(lastSuccessfulExchange(receipts)?.exchangeId).toBe(first.receipt.exchangeId);

    drive.client.exportFile = exportFile;
    const retry = await run(drive, sink, id, receipts, later(180_000));
    if (!retry.ok) throw new Error(retry.error);
    expect(retry.receipt).toMatchObject({ status: "applied", source: { versionId: "v:43" } });
    expect(attached.map(({ versionId, text }) => ({ versionId, text }))).toEqual([
      { versionId: "v:41", text: fixture.files.selected.content },
      { versionId: "v:43", text: "Latest venue brief" },
    ]);
  });

  it("refuses a checksum-less download if Drive no longer returns its metadata", async () => {
    const id = fixture.files.selected.id;
    const drive = fakeDrive([{
      id, name: "Hall B plan.pdf", mimeType: "application/pdf", version: "3",
      headRevisionId: "0Bsynthetic", modifiedTime: "2026-12-08T10:00:00.000Z", content: "%PDF-synthetic",
    }]);
    const { sink, attached } = fakeSink();
    const download = drive.client.download;
    drive.client.download = async (fileId) => {
      const bytes = await download(fileId);
      drive.files.length = 0;
      return bytes;
    };

    expect(await run(drive, sink, id)).toMatchObject({
      ok: true,
      reference: null,
      receipt: { status: "refused", error: "source_unavailable", source: { versionId: "rev:0Bsynthetic" } },
    });
    expect(drive.calls).toEqual([`get:${id}`, `download:${id}`, `get:${id}`]);
    expect(attached).toEqual([]);
  });

  it("a Google Doc export that failed is retried at the same version: applied once, then unchanged with no second export", async () => {
    const drive = fakeDrive(folder()), { sink, attached } = fakeSink();
    const id = fixture.files.selected.id;
    const exportFile = drive.client.exportFile;
    drive.client.exportFile = async () => { throw new Error("500 internalError"); };
    const failed = await run(drive, sink, id);
    if (!failed.ok) throw new Error(failed.error);
    expect(failed.receipt).toMatchObject({ status: "refused", error: "source_unavailable", source: { versionId: "v:41" } });
    drive.client.exportFile = exportFile;
    const retry = await run(drive, sink, id, [failed.receipt]);
    if (!retry.ok) throw new Error(retry.error);
    expect(retry.receipt).toMatchObject({ status: "applied", source: { versionId: "v:41" } });
    expect(retry.reference?.kind).toBe("file");
    expect(attached).toHaveLength(1);
    expect(attached[0].mimeType).toBe("application/pdf");
    expect(lastImport([failed.receipt, retry.receipt], id)).toMatchObject({ versionId: "v:41", importedAt: retry.receipt.at });
    // An export has no checksum: the re-pick is unchanged with no reference, and nothing is exported again.
    const again = await run(drive, sink, id, [failed.receipt, retry.receipt]);
    expect(again).toMatchObject({ ok: true, reference: null, receipt: { status: "unchanged" } });
    expect(attached).toHaveLength(1);
  });

  it("uses a binary file's head revision as its version, and refuses unsupported or oversized files", async () => {
    const pdf: Stored = { id: fixture.files.selected.id, name: "Hall B plan.pdf", mimeType: "application/pdf", version: "3", headRevisionId: "0Bsynthetic", modifiedTime: "2026-12-08T10:00:00.000Z", size: "12", content: "%PDF-synthetic" };
    const { sink } = fakeSink();
    const ok = await run(fakeDrive([pdf]), sink, pdf.id);
    expect(ok).toMatchObject({ ok: true, receipt: { status: "applied", source: { versionId: "rev:0Bsynthetic" } } });
    const dwg = await run(fakeDrive([{ ...pdf, mimeType: "image/vnd.dwg" }]), sink, pdf.id);
    expect(dwg).toMatchObject({ ok: true, reference: null, receipt: { status: "refused", error: "unsupported_format", requestedFormat: "image/vnd.dwg" } });
    const big = await run(fakeDrive([{ ...pdf, size: String(26 * 1024 * 1024) }]), sink, pdf.id);
    expect(big).toMatchObject({ ok: true, reference: null, receipt: { status: "refused", error: "too_large" } });
  });

  it("does not restore an unchanged binary revision after the project copy was deleted", async () => {
    const content = "%PDF-synthetic plan";
    const checksum = await sha256(new TextEncoder().encode(content));
    const pdf: Stored = { id: fixture.files.selected.id, name: "Hall B plan.pdf", mimeType: "application/pdf", version: "3", headRevisionId: "0Bsynthetic", modifiedTime: "2026-12-08T10:00:00.000Z", size: "19", sha256Checksum: checksum, content };
    const drive = fakeDrive([pdf]), { sink, attached } = fakeSink();
    const first = await run(drive, sink, pdf.id);
    if (!first.ok) throw new Error(first.error);
    expect(first.reference?.fileId).toBe(checksum);
    // Still in Files: unchanged, no download, no write; the stored reference comes back for the caller to attach.
    const same = await run(drive, sink, pdf.id, [first.receipt]);
    expect(same).toMatchObject({ ok: true, reference: { kind: "file", fileId: checksum }, receipt: { status: "unchanged" } });
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(1);
    expect(attached).toHaveLength(1); // no second put
    // Deleted from Files: preserve the refusal and the original import receipt.
    attached.length = 0;
    const again = await run(drive, sink, pdf.id, [first.receipt]);
    expect(again).toMatchObject({ ok: true, reference: null, receipt: { status: "refused", error: "target_deleted" } });
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(1);
    expect(attached).toEqual([]);
  });

  it("retains the imported content identity for a deleted Doc export", async () => {
    const drive = fakeDrive(folder()), { sink, attached } = fakeSink();
    const first = await run(drive, sink, fixture.files.selected.id);
    if (!first.ok) throw new Error(first.error);
    attached.length = 0;
    const again = await run(drive, sink, fixture.files.selected.id, [first.receipt]);
    expect(again).toMatchObject({ ok: true, reference: null, receipt: { status: "refused", error: "target_deleted" } });
    expect(drive.calls.filter((c) => c.startsWith("export:"))).toHaveLength(1);
  });

  it("a revoked or ended Drive grant reads nothing, and the last successful exchange stays", async () => {
    const drive = fakeDrive(folder()), { sink, attached } = fakeSink();
    const id = fixture.files.selected.id;
    const first = await run(drive, sink, id);
    if (!first.ok) throw new Error(first.error);
    const receipts = [first.receipt];
    const before = lastSuccessfulExchange(receipts);
    drive.calls.length = 0;
    const attempt = (connection: { revokedAt: string | null; expiresAt: string | null }) =>
      importSelectedFile({ selection: pick(), fileId: id, ownerId, projectId, connectionId: "conn_drive_1", connection, exchangeId: "exc_drive_revoked", client: drive.client, sink, previous: receipts, now: later(120_000) });
    expect(await attempt({ revokedAt: later(90_000).toISOString(), expiresAt: null })).toEqual({ ok: false, error: "connection_revoked", status: 401 });
    expect(await attempt({ revokedAt: null, expiresAt: later(100_000).toISOString() })).toEqual({ ok: false, error: "connection_revoked", status: 401 });
    expect(drive.calls).toEqual([]);
    expect(attached).toHaveLength(1);
    // A refusal before any exchange writes no receipt: the directory's last exchange is unchanged.
    expect(lastSuccessfulExchange(receipts)).toEqual(before);
    // Another user's selection is still a 404 first, so a revoked grant does not reveal it exists.
    const other = await importSelectedFile({ selection: { ...pick(), ownerId: "usr_synthetic_other" }, fileId: id, ownerId, projectId, connectionId: "conn_drive_1", connection: { revokedAt: later(90_000).toISOString(), expiresAt: null }, exchangeId: "exc_x", client: drive.client, sink, previous: [], now: later(120_000) });
    expect(other).toEqual({ ok: false, error: "not_owner", status: 404 });
  });

  it("refuses Picker responses that are not an explicit pick", () => {
    const ctx = { selectionId: "s", ownerId, projectId, now: T0 };
    expect(selectionFromPicker({ action: "cancel" }, ctx)).toMatchObject({ ok: false });
    expect(selectionFromPicker({ action: "picked", docs: [] }, ctx)).toMatchObject({ ok: false });
    expect(selectionFromPicker({ action: "picked", docs: [{ id: "../../x" }] }, ctx)).toMatchObject({ ok: false });
    const many = Array.from({ length: 11 }, (_, i) => ({ id: `doc_synthetic_many_${String(i).padStart(4, "0")}` }));
    expect(selectionFromPicker({ action: "picked", docs: many }, ctx)).toMatchObject({ ok: false });
  });
});

describe("stays unavailable", () => {
  it("is off, listed as not available yet, has no route, and asks only for drive.file", async () => {
    expect(DRIVE_IMPORT_ENABLED).toBe(false);
    expect(DRIVE_SCOPE).toBe("https://www.googleapis.com/auth/drive.file");
    expect(CONNECTORS.find((c) => c.id === "google-drive")).toMatchObject({ availability: "planned", mode: "versioned", direction: "in" });
    await resetDatabase();
    const user = await registerUser("drive-unavailable@example.test");
    for (const path of ["/api/drive/import", "/api/connect/google-drive/import", "/api/projects/x/drive-import"])
      expect((await requestAs(user, path, { method: "POST" })).status, path).toBe(404);
  });
});
