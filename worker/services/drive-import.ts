import { ownedProject } from "../routes/projects";
/**
 * Google Drive selected-file import boundary (#146). Not wired to any route:
 * the connector stays "Not available yet" until the owner's Google project
 * (Picker + drive.file) and the #134 persisted brief draft exist.
 *
 * What this module fixes now, with fakes standing in for Google:
 *  - Only files the user explicitly picked are ever fetched. The Drive client
 *    interface has no list or search method, and an id outside the selection
 *    is refused before any client call (not_selected).
 *  - A selection is short-lived (SELECTION_TTL_MS); older ones are refused
 *    (selection_expired) and the user picks again.
 *  - Each import is a connect/v1 ExchangeReceipt whose source is the Drive
 *    file id plus an immutable version id, with the import time. Re-importing
 *    the same version is "unchanged": no download, no write, and the last
 *    import time stays the first one.
 *  - Bytes go to a ProjectFileSink: in production, the same storage and
 *    SHA-256 dedup as POST /api/projects/:id/files (#152). A #134 brief draft
 *    then refers to the result as {kind:"file", fileId} (#218). Drafts never
 *    see Drive ids or tokens; this module adds no draft API.
 *
 * Sign-in is untouched: it keeps openid email profile
 * (worker/test/google-signin-scope.test.ts). Drive access is a separate grant
 * for DRIVE_SCOPE only.
 */
import { CONNECT_CONTRACT, canExchange, type Connection, type ExchangeErrorCode, type ExchangeReceipt, type SourceVersion } from "../../shared/connect-contract";
import type { Env } from "../env";
import { putProjectFile, usableProjectFile } from "./projectFiles";

/** The only Drive scope the import will ever request (per-file access to picked files). */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** How long a Picker selection may be used to import. */
export const SELECTION_TTL_MS = 10 * 60 * 1000;
/** Most files one selection may carry. */
export const MAX_SELECTED_FILES = 10;
/** Largest file the import reads: the project Files limit (worker/routes/assets.ts). */
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
/** Off until the prerequisites in docs/drive-import.md are met. */
export const DRIVE_IMPORT_ENABLED = false;

/**
 * Accepted source types. Every result is a type project Files already stores
 * (PDF, PNG, JPEG, WebP): Google formats are exported as PDF, others downloaded.
 */
export const ACCEPTED_TYPES: Record<string, { format: string; exportAs?: string }> = {
  "application/vnd.google-apps.document": { format: "Google Docs", exportAs: "application/pdf" },
  "application/vnd.google-apps.spreadsheet": { format: "Google Sheets", exportAs: "application/pdf" },
  "application/pdf": { format: "PDF" },
  "image/png": { format: "PNG" },
  "image/jpeg": { format: "JPEG" },
  "image/webp": { format: "WebP" },
};
const ACCEPTED_FORMATS = Object.values(ACCEPTED_TYPES).map((t) => t.format);

/** The part of a Google Picker ResponseObject this boundary reads. */
export interface PickerResponse {
  action: string;
  docs?: { id: string; name?: string; mimeType?: string; parentId?: string }[];
}

/** What the server keeps after a pick: the ids, who picked them, for which project, and until when. */
export interface Selection {
  selectionId: string;
  ownerId: string;
  projectId: string;
  fileIds: string[];
  pickedAt: string;
  expiresAt: string;
}

/** Drive v3 files.get fields the import asks for. */
export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  /** Monotonic per-file version, as Drive returns it (a decimal string). */
  version: string;
  modifiedTime: string;
  /** Binary files only; Google Docs/Sheets have none. */
  headRevisionId?: string;
  /** Bytes, binary files only (a decimal string). */
  size?: string;
  /**
   * SHA-256 of the content, hex, binary files only (Drive v3 `sha256Checksum`).
   * It is also the project file id those bytes would get, so an unchanged
   * revision can be checked against Files without downloading it again.
   */
  sha256Checksum?: string;
}

/**
 * The Drive calls the import may make, all by file id. There is deliberately
 * no list, search or folder call: a folder's other files cannot be reached.
 */
export interface DriveClient {
  getFile(fileId: string, signal?: AbortSignal): Promise<DriveFileMeta>;
  download(fileId: string, signal?: AbortSignal): Promise<Uint8Array>;
  exportFile(fileId: string, mimeType: string, signal?: AbortSignal): Promise<Uint8Array>;
}

/**
 * Stores imported bytes as a project file and returns its id (the SHA-256 of
 * the bytes). Production: the storage and dedup of POST /api/projects/:id/files.
 */
export interface ProjectFileSink {
  put(input: {
    ownerId: string;
    projectId: string;
    name: string;
    contentType: string;
    bytes: Uint8Array;
    source: SourceVersion;
  }): Promise<{ fileId: string }>;
  /** Whether the project still holds this file (the user may have deleted it). */
  has(input: { ownerId: string; projectId: string; fileId: string }): Promise<boolean>;
}

export type Refusal = { ok: false; error: ExchangeErrorCode; status: number };
const refuse = (error: ExchangeErrorCode, status: number): Refusal => ({ ok: false, error, status });

/** Turn a Picker response into a selection, or refuse it. */
export function selectionFromPicker(
  response: PickerResponse,
  ctx: { selectionId: string; ownerId: string; projectId: string; now?: Date },
): { ok: true; selection: Selection } | Refusal {
  if (response.action !== "picked" || !response.docs?.length) return refuse("version_not_selected", 400);
  const ids = [...new Set(response.docs.map((d) => d.id).filter((id) => typeof id === "string" && /^[\w-]{10,200}$/.test(id)))];
  if (!ids.length || ids.length !== response.docs.length || ids.length > MAX_SELECTED_FILES)
    return refuse("version_not_selected", 400);
  const now = ctx.now ?? new Date();
  return {
    ok: true,
    selection: {
      selectionId: ctx.selectionId,
      ownerId: ctx.ownerId,
      projectId: ctx.projectId,
      fileIds: ids,
      pickedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SELECTION_TTL_MS).toISOString(),
    },
  };
}

/** The immutable version id for a Drive file: its head revision, else its version number. */
export function driveVersionId(file: Pick<DriveFileMeta, "version" | "headRevisionId">): string {
  return file.headRevisionId ? `rev:${file.headRevisionId}` : `v:${file.version}`;
}

export function sourceFor(file: DriveFileMeta): SourceVersion {
  return {
    system: "google-drive",
    host: "drive.google.com",
    modelId: file.id,
    versionId: driveVersionId(file),
    label: file.name.slice(0, 200),
    createdAt: file.modifiedTime,
  };
}

/**
 * The version and time the UI shows for a file: the version of the newest
 * applied import, and when that version was first imported. Receipts are
 * ordered by `at` (when each import started), not by when they finished, so a
 * slow refresh of an older revision never hides a newer one. Two overlapping
 * refreshes of the same version both apply (neither saw the other's receipt);
 * the time shown stays the first one's, as for a sequential re-import.
 */
export function lastImport(receipts: ExchangeReceipt[], fileId: string) {
  const applied = receipts
    .filter((x) => x.connector === "google-drive" && x.status === "applied" && x.source.modelId === fileId)
    .sort((a, b) => b.at.localeCompare(a.at));
  if (!applied.length) return null;
  let first = applied[0];
  for (const r of applied.slice(1)) {
    if (r.source.versionId !== first.source.versionId) break;
    first = r;
  }
  return { versionId: first.source.versionId, importedAt: first.at, exchangeId: first.exchangeId };
}

export interface ImportInput {
  selection: Selection;
  fileId: string;
  /** The signed-in user and project the request is for. */
  ownerId: string;
  projectId: string;
  connectionId: string;
  /**
   * The Drive connection's grant state. Required, so no caller can skip it:
   * a revoked or ended grant starts no new exchange (connect-contract).
   */
  connection: Pick<Connection, "revokedAt" | "expiresAt">;
  exchangeId: string;
  client: DriveClient;
  sink: ProjectFileSink;
  /**
   * Earlier receipts for this connection, in any order. Read before the
   * download and again after it, so pass the live list (or a store view) that
   * other imports append to: an overlapping refresh of the same version is
   * then `unchanged` instead of a second `applied`.
   */
  previous: ExchangeReceipt[];
  /** A route must read its authoritative grant again before committing an import. */
  readConnection?: () => Promise<ImportInput["connection"] | null>;
  signal?: AbortSignal;
  now?: Date;
}

/**
 * Import one selected file into the project's brief draft. Refusals before
 * any Drive call return a Refusal; anything after metadata is a receipt.
 */
export async function importSelectedFile(
  input: ImportInput,
): Promise<
  | {
      ok: true;
      receipt: ExchangeReceipt;
      /** Exactly what a #218 draft reference accepts (its schema is strict): pass it as is. */
      reference: { kind: "file"; fileId: string } | null;
      /** For display only; Files keeps it in the file's metadata. */
      name: string | null;
    }
  | Refusal
> {
  const { selection, fileId } = input;
  const now = input.now ?? new Date();
  if (selection.ownerId !== input.ownerId || selection.projectId !== input.projectId) return refuse("not_owner", 404);
  const checkAccess = async () => {
    if (input.signal?.aborted) return refuse("cancelled", 409);
    if (Date.parse(selection.expiresAt) <= (input.now ?? new Date()).getTime())
      return refuse("selection_expired", 410);
    const grant = input.readConnection ? await input.readConnection().catch(() => null) : input.connection;
    return grant && canExchange(grant, input.now ?? new Date()) ? null : refuse("connection_revoked", 401);
  };
  const denied = await checkAccess();
  if (denied) return denied;
  if (!selection.fileIds.includes(fileId)) return refuse("not_selected", 404);

  const file = await input.client.getFile(fileId, input.signal).catch(() => null);
  if (!file || file.id !== fileId) return refuse("source_unavailable", 502);
  // Without either, two contents would share one version id and a later change would look unchanged.
  if (!file.headRevisionId && !file.version) return refuse("source_unavailable", 502);
  const source = sourceFor(file);
  const receipt = (over: Partial<ExchangeReceipt>): ExchangeReceipt => ({
    contract: CONNECT_CONTRACT,
    exchangeId: input.exchangeId,
    connectionId: input.connectionId,
    connector: "google-drive",
    direction: "in",
    source,
    scope: { projectId: input.projectId, sceneId: null },
    ownerId: input.ownerId,
    status: "applied",
    error: null,
    revision: null,
    target: null,
    at: now.toISOString(),
    ...over,
  });

  const refusals = (denied: Refusal) => ({
    ok: true as const, reference: null, name: null,
    receipt: receipt({ status: "refused", error: denied.error }),
  });
  const afterMetadata = await checkAccess();
  if (afterMetadata) return refusals(afterMetadata);
  const type = ACCEPTED_TYPES[file.mimeType];
  if (!type)
    return {
      ok: true,
      reference: null,
      name: null,
      receipt: receipt({ status: "refused", error: "unsupported_format", requestedFormat: file.mimeType.slice(0, 60), acceptedFormats: ACCEPTED_FORMATS }),
    };
  if (file.size && Number(file.size) > MAX_IMPORT_BYTES)
    return { ok: true, reference: null, name: null, receipt: receipt({ status: "refused", error: "too_large" }) };

  const previous = () => input.previous.filter(old => old.ownerId === input.ownerId
    && old.scope.projectId === input.projectId && old.connector === "google-drive" && old.status === "applied");
  const hasFile = (fileId: string) => input.sink.has({ ownerId: input.ownerId, projectId: input.projectId, fileId });
  const checksum = !type.exportAs && /^[0-9a-f]{64}$/i.test(file.sha256Checksum ?? "") ? file.sha256Checksum!.toLowerCase() : null;
  const alreadyImported = async () => {
    const matching = previous().find(old => old.source.modelId === fileId
      && old.source.versionId === source.versionId && old.exchangeId !== input.exchangeId);
    if (!matching) return null;
    const expected = matching.importedFileId ?? checksum;
    if (!expected) return { stored: null, removed: false }; // Historical receipt without a content identity.
    return await hasFile(expected) ? { stored: type.exportAs ? null : expected, removed: false } : { stored: null, removed: true };
  };
  const unchanged = ({ stored }: { stored: string | null }) => ({
    ok: true as const,
    reference: stored ? { kind: "file" as const, fileId: stored } : null,
    name: stored ? file.name.slice(0, 200) : null,
    receipt: receipt({ status: "unchanged" }),
  });
  const before = await alreadyImported();
  const beforeDownload = await checkAccess();
  if (beforeDownload) return refusals(beforeDownload);
  if (before) return before.removed ? refusals(refuse("target_deleted", 410)) : unchanged(before);

  // A download or export that fails after metadata is still an exchange: a
  // refused source_unavailable receipt, nothing written, so the last import
  // and the last successful exchange stay where they were and a retry is safe.
  let bytes: Uint8Array;
  try {
    bytes = type.exportAs ? await input.client.exportFile(fileId, type.exportAs, input.signal) : await input.client.download(fileId, input.signal);
  } catch {
    return refusals(await checkAccess() ?? refuse("source_unavailable", 502));
  }
  if (bytes.byteLength > MAX_IMPORT_BYTES)
    return { ok: true, reference: null, name: null, receipt: receipt({ status: "refused", error: "too_large" }) };

  // An export or a download without a checksum reads the current file. Check
  // the same selected ID again before associating those bytes with a version.
  if (!checksum) {
    const beforeVerification = await checkAccess();
    if (beforeVerification) return refusals(beforeVerification);
    const current = await input.client.getFile(fileId, input.signal).catch(() => null);
    if (
      !current || current.id !== fileId || current.mimeType !== file.mimeType ||
      current.version !== file.version || driveVersionId(current) !== source.versionId
    ) return refusals(await checkAccess() ?? refuse("source_unavailable", 502));
  }

  // Checked again after the download: an overlapping refresh of the same
  // version may have been applied meanwhile (`previous` is read live). Then
  // this one is unchanged and writes nothing, whichever started first.
  const after = await alreadyImported();
  if (after?.removed) return refusals(refuse("target_deleted", 410));
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  if (checksum && checksum !== digest) return refusals(refuse("source_unavailable", 502));
  if (previous().some(old => old.importedFileId === digest) && !await hasFile(digest))
    return refusals(refuse("target_deleted", 410));
  const beforeCommit = await checkAccess();
  if (beforeCommit) return refusals(beforeCommit);
  if (after) return unchanged(after);
  const name = file.name.slice(0, 200);
  const { fileId: stored } = await input.sink.put({
    ownerId: input.ownerId,
    projectId: input.projectId,
    name,
    contentType: type.exportAs ?? file.mimeType,
    bytes,
    source,
  });
  return { ok: true, reference: { kind: "file", fileId: stored }, name, receipt: receipt({ importedFileId: digest }) };
}

/**
 * The production sink: project Files storage and SHA-256 dedup (#152), the same
 * code as POST /api/projects/:id/files. The caller has already checked that
 * `userId` owns the project; a put for anyone else is refused.
 */
export function projectFileSink(env: Env, userId: string): ProjectFileSink {
  return {
    async put(input) {
      if (input.ownerId !== userId) throw new Error("Project file sink used for another user");
      await ownedProject(env.DB, input.projectId, userId);
      const { file } = await putProjectFile(env, {
        userId,
        projectId: input.projectId,
        bytes: input.bytes,
        contentType: input.contentType,
        name: input.name,
        origin: "import",
      });
      return { fileId: file.id };
    },
    async has(input) {
      if (input.ownerId !== userId) throw new Error("Project file sink used for another user");
      await ownedProject(env.DB, input.projectId, userId);
      return (await usableProjectFile(env, userId, input.projectId, input.fileId)) !== null;
    },
  };
}
