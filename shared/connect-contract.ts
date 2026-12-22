/**
 * Connect exchange contract, v1 (#141), for the versioned connectors that
 * come next: Speckle import (#143), published takes (#145) and Drive import
 * (#146). It is the smallest settled boundary they share:
 *
 *  - source version  the exact version a user selected (never "latest")
 *  - scope           the project, and optionally the one scene, it touches
 *  - ownership       the signed-in user who owns that project; checked server side
 *  - import preview  what applying would change, before anything is written
 *  - receipt         one row per exchange; re-applying the same version is a no-op
 *  - revocation      a revoked connection starts no new exchange; past receipts stay
 *  - last success    the newest applied receipt, shown in the Connect directory
 *
 * The live MCP connection (#142) is the baseline: its connection, revocation
 * and last exchange come from GET /api/tokens and DELETE /api/tokens/:id, and
 * connectionFromToken maps them onto the same Connection shape.
 *
 * Changing a field's meaning needs connect/v2; adding an optional field does not.
 */
import { z } from "zod";

export const CONNECT_CONTRACT = "scenographist.connect/v1" as const;

export const connectorIds = ["mcp", "speckle", "frozen-takes", "google-drive"] as const;
export type ConnectorId = (typeof connectorIds)[number];

const iso = z.string().datetime({ offset: true });
const id = z.string().min(1).max(200);

/** The version a user picked. versionId is the source system's own immutable id. */
export const sourceVersionSchema = z.object({
  system: z.enum(["speckle", "scenographist-take", "google-drive"]),
  /** Speckle server host, e.g. app.speckle.systems; absent for our own takes. */
  host: z.string().min(1).max(253).optional(),
  projectId: id.optional(),
  modelId: id.optional(),
  versionId: id,
  /** What the user saw when choosing (version message, file name, take name). */
  label: z.string().max(200).optional(),
  /** When the source created that version, if it says. */
  createdAt: iso.optional(),
});
export type SourceVersion = z.infer<typeof sourceVersionSchema>;

/** Where an exchange reads or writes in Scenographist. */
export const scopeSchema = z.object({
  projectId: id,
  /** null: project level (a new scene, or a take's own scene for #145). */
  sceneId: id.nullable(),
});
export type ExchangeScope = z.infer<typeof scopeSchema>;

/** Stable refusal codes a connector route answers with (HTTP status in brackets). */
export const exchangeErrorCodes = [
  "not_owner", // 404: the project or scene is not the caller's (never 403, so ids do not leak)
  "connection_revoked", // 401: the connection was revoked; nothing is read or written
  "version_not_selected", // 400: no exact versionId was given ("latest" is not accepted)
  "unsupported_units", // 422: the source's units cannot be converted to metres
  "preview_stale", // 409: the scene revision moved since the preview; preview again
  "source_unavailable", // 502: the source system refused or failed; nothing was written
  "unsupported_format", // 415: the receiving side asked for a format this project cannot send; see acceptedFormats
  "not_selected", // 404: the file was not explicitly selected by this user; it is never fetched (#146)
  "selection_expired", // 410: the selection is older than its window; pick the file again (#146)
  "target_deleted", // 410: a previously imported project copy was removed
  "cancelled", // 409: the selected import was stopped before storage
  "too_large", // 413: the source file is over the import limit; nothing was written
] as const;
export type ExchangeErrorCode = (typeof exchangeErrorCodes)[number];

/** Built before anything is written; applying names the preview it accepts. */
export const importPreviewSchema = z.object({
  contract: z.literal(CONNECT_CONTRACT),
  previewId: id,
  connector: z.enum(connectorIds),
  source: sourceVersionSchema,
  scope: scopeSchema,
  /** Scene revision the preview was computed against; apply refuses with preview_stale if it moved. */
  baseRevision: z.number().int().nonnegative().nullable(),
  /** Source units and the factor to metres actually used. */
  units: z.object({ source: z.string().min(1).max(20), toMetres: z.number().positive() }),
  /** Source origin expressed in scene metres; kept, never silently zeroed. */
  originOffset: z.object({ x: z.number(), y: z.number(), z: z.number() }),
  summary: z.object({
    added: z.number().int().nonnegative(),
    changed: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
  }),
  /** Source object ids carried onto scene objects, so a re-import matches them. */
  sourceIds: z.array(id).max(10_000),
  /** True when this exact version was already applied to this scope: applying changes nothing. */
  alreadyApplied: z.boolean(),
  createdAt: iso,
  expiresAt: iso,
});
export type ImportPreview = z.infer<typeof importPreviewSchema>;

/** One row per exchange attempt that got past validation. */
export const exchangeReceiptSchema = z.object({
  contract: z.literal(CONNECT_CONTRACT),
  exchangeId: id,
  connectionId: id,
  connector: z.enum(connectorIds),
  direction: z.enum(["in", "out"]),
  source: sourceVersionSchema,
  scope: scopeSchema,
  /** The owning user's id; a receipt is only ever listed to its owner. */
  ownerId: id,
  status: z.enum(["applied", "unchanged", "refused"]),
  /** Set for refused receipts. */
  error: z.enum(exchangeErrorCodes).nullable(),
  /** Scene revision after an applied import; null for unchanged/refused/out. */
  revision: z.number().int().nonnegative().nullable(),
  /** preview_stale: the scene's revision now, so the UI can offer "Re-sync from rev N". */
  currentRevision: z.number().int().nonnegative().optional(),
  /** unsupported_format: what was asked for, and what this project can send instead. */
  requestedFormat: z.string().min(1).max(60).optional(),
  acceptedFormats: z.array(z.string().min(1).max(60)).max(20).optional(),
  /** Owner-only content identity for an applied Drive import. */
  importedFileId: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** For #145: the named receiving application and version, when verified. */
  target: z.object({ application: z.string().min(1).max(60), version: z.string().min(1).max(40) }).nullable(),
  at: iso,
});
export type ExchangeReceipt = z.infer<typeof exchangeReceiptSchema>;

/** What the Connect directory shows per connection, for every connector. */
export const connectionSchema = z.object({
  contract: z.literal(CONNECT_CONTRACT),
  connectionId: id,
  connector: z.enum(connectorIds),
  label: z.string().max(200),
  mode: z.enum(["live", "versioned", "files"]),
  direction: z.enum(["in", "out", "two-way"]),
  access: z.enum(["read", "write"]),
  scope: z.object({ projectId: id.nullable(), sceneId: id.nullable() }),
  createdAt: iso,
  expiresAt: iso.nullable(),
  revokedAt: iso.nullable(),
  /** Newest successful exchange; null until there is one. */
  lastSuccessfulExchange: z
    .object({ at: iso, exchangeId: id.nullable(), source: sourceVersionSchema.nullable() })
    .nullable(),
});
export type Connection = z.infer<typeof connectionSchema>;

/** Newest applied (or unchanged) receipt for a connection: the directory's "last exchange". */
export function lastSuccessfulExchange(receipts: ExchangeReceipt[]): Connection["lastSuccessfulExchange"] {
  const ok = receipts.filter((r) => r.status !== "refused").sort((a, b) => b.at.localeCompare(a.at))[0];
  return ok ? { at: ok.at, exchangeId: ok.exchangeId, source: ok.source } : null;
}

/** May this connection start a new exchange now? Revoked or expired: no. */
export function canExchange(c: Pick<Connection, "revokedAt" | "expiresAt">, at: Date = new Date()): boolean {
  if (c.revokedAt) return false;
  return !c.expiresAt || Date.parse(c.expiresAt) > at.getTime();
}

/** The MCP token row from GET /api/tokens (the existing baseline). */
export interface TokenListRow {
  id: string;
  label: string;
  access?: "read" | "write";
  projectId?: string | null;
  sceneId?: string | null;
  createdAt: string;
  revokedAt: string | null;
  expiresAt?: string | null;
  lastExchangeAt?: string | null;
}

/** Map an MCP token onto the shared Connection shape (live, two-way or read-only out). */
export function connectionFromToken(t: TokenListRow): Connection {
  const access = t.access ?? "write";
  return {
    contract: CONNECT_CONTRACT,
    connectionId: t.id,
    connector: "mcp",
    label: t.label,
    mode: "live",
    direction: access === "read" ? "out" : "two-way",
    access,
    scope: { projectId: t.projectId ?? null, sceneId: t.sceneId ?? null },
    createdAt: t.createdAt,
    expiresAt: t.expiresAt ?? null,
    revokedAt: t.revokedAt,
    lastSuccessfulExchange: t.lastExchangeAt ? { at: t.lastExchangeAt, exchangeId: null, source: null } : null,
  };
}
