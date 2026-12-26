/**
 * #146 with #1012: what Drive can do to a file between our two metadata reads,
 * and what a retry then sees. Google is a fake; no Google call is made.
 */
import { expect, it } from "vitest";
import type { ExchangeReceipt } from "../../shared/connect-contract";
import { importSelectedFile, lastImport, type DriveClient, type DriveFileMeta, type ImportInput, type ProjectFileSink } from "../services/drive-import";

const ID = "1SyntheticSelectedFile", T0 = Date.parse("2026-12-09T12:00:00.000Z");
const PDF = "application/pdf", DOC = "application/vnd.google-apps.document";
const meta = (over: Partial<DriveFileMeta> = {}): DriveFileMeta => ({ id: ID, name: "Plan", mimeType: PDF, version: "3", headRevisionId: "rev-a", modifiedTime: "2026-12-08T10:00:00.000Z", ...over });
const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
let n = 0;

/** `during` runs while the bytes are on their way. */
async function attempt(file: DriveFileMeta | null, during: (d: { file: DriveFileMeta | null; bytes: string }) => void = () => {}, over: Partial<ImportInput> = {}, bytes = "%PDF-a") {
  const drive = { file, bytes }, calls: string[] = [], stored: string[] = [];
  const read = async () => { const out = new TextEncoder().encode(drive.bytes); calls.push("bytes"); during(drive); return out; };
  const client: DriveClient = { download: read, exportFile: read,
    getFile: async () => { calls.push("meta"); if (!drive.file) throw new Error("404"); return { ...drive.file }; } };
  const sink: ProjectFileSink = { has: async () => true, put: async (i) => { const fileId = await hex(i.bytes); stored.push(new TextDecoder().decode(i.bytes)); return { fileId }; } };
  const result = await importSelectedFile({ fileId: ID, ownerId: "o", projectId: "p", connectionId: "c", connection: { revokedAt: null, expiresAt: null },
    selection: { selectionId: "s", ownerId: "o", projectId: "p", fileIds: [ID], pickedAt: new Date(T0).toISOString(), expiresAt: new Date(T0 + 600_000).toISOString() },
    exchangeId: `x${++n}`, client, sink, previous: [], now: new Date(T0 + n), ...over });
  return { result, calls, stored };
}
const refused = (error: string) => ({ ok: true, reference: null, receipt: { status: "refused", error } });

it.each<[string, DriveFileMeta | null]>([
  ["another file answers for this id", meta({ id: "1SomebodyElsesFile00" })],
  ["the type changed", meta({ mimeType: "image/png" })],
  ["the head revision changed", meta({ headRevisionId: "rev-b" })],
  ["the head revision disappeared", meta({ headRevisionId: undefined })],
  ["only the version number moved", meta({ version: "4" })],
  ["the version is missing", meta({ version: undefined as unknown as string })],
  ["the file is gone", null],
])("stores nothing when, after a download without a checksum, %s", async (_name, next) => {
  const { result, stored, calls } = await attempt(meta(), (d) => { d.file = next; });
  expect(result).toMatchObject(refused("source_unavailable"));
  expect([stored, calls]).toEqual([[], ["meta", "bytes", "meta"]]);
});

it("ignores a rename, which does not change the version we compare", async () => {
  const { result, stored } = await attempt(meta(), (d) => { d.file = meta({ name: "Renamed" }); });
  expect(result).toMatchObject({ ok: true, name: "Plan", receipt: { status: "applied" } });
  expect(stored).toEqual(["%PDF-a"]);
});

it("refuses other bytes than the checksum names, without a second metadata read", async () => {
  const sha256Checksum = await hex(new TextEncoder().encode("%PDF-a"));
  const good = await attempt(meta({ sha256Checksum }));
  expect(good.result).toMatchObject({ receipt: { status: "applied", importedFileId: sha256Checksum } });
  const swapped = await attempt(meta({ sha256Checksum }), undefined, {}, "%PDF-substituted");
  expect(swapped.result).toMatchObject(refused("source_unavailable"));
  expect([swapped.stored, swapped.calls]).toEqual([[], ["meta", "bytes"]]);
});

it("refuses a wrong identity on the first read, before any bytes move", async () => {
  const { result, calls } = await attempt(meta({ id: "1SomebodyElsesFile00" }));
  expect([result, calls]).toEqual([{ ok: false, error: "source_unavailable", status: 502 }, ["meta"]]);
});

it.each<[string, Partial<DriveFileMeta>]>([
  ["a Doc", { mimeType: DOC, headRevisionId: undefined, version: undefined as unknown as string }],
  ["a PDF", { headRevisionId: undefined, version: undefined as unknown as string }],
  ["an empty version", { headRevisionId: undefined, version: "" }],
])("refuses %s that Drive gives no version for, because nothing could tell two contents apart", async (_name, over) => {
  const { result, stored } = await attempt(meta(over));
  expect(stored).toEqual([]);
  expect(JSON.stringify(result)).toContain("source_unavailable");
});

it("access withdrawn while the bytes are on their way, or during the second read, stores nothing", async () => {
  for (const after of [1, 2]) {
    let live = true, reads = 0;
    const { result, stored } = await attempt(meta(), () => { if (after === 1) live = false; }, {
      readConnection: async () => { reads++; if (after === 2 && reads > 4) live = false; return { revokedAt: live ? null : new Date(T0).toISOString(), expiresAt: null }; },
    });
    expect([result, stored]).toMatchObject([refused("connection_revoked"), []]);
  }
});

it("a retry after a change reads everything again, applies the new version once, and then has nothing to do", async () => {
  const receipts: ExchangeReceipt[] = [];
  const keep = (r: Awaited<ReturnType<typeof attempt>>) => { if (r.result.ok) receipts.push(r.result.receipt); return r; };
  const b = meta({ headRevisionId: "rev-b", version: "4" });
  keep(await attempt(meta(), undefined, { previous: receipts }));
  const before = lastImport(receipts, ID);
  keep(await attempt(b, (d) => { d.file = meta({ headRevisionId: "rev-c", version: "5" }); }, { previous: receipts }, "%PDF-b"));
  expect(lastImport(receipts, ID)).toEqual(before);
  const c = meta({ headRevisionId: "rev-c", version: "5" });
  const retry = keep(await attempt(c, undefined, { previous: receipts }, "%PDF-c"));
  expect([retry.result, retry.stored]).toMatchObject([{ receipt: { status: "applied", source: { versionId: "rev:rev-c" } } }, ["%PDF-c"]]);
  const again = keep(await attempt(c, undefined, { previous: receipts }, "%PDF-c"));
  expect([again.result, again.calls, again.stored]).toMatchObject([{ receipt: { status: "unchanged" } }, ["meta"], []]);
});
