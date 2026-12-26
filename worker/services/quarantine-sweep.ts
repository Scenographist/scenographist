/**
 * Remove private upload copies that nothing needs any more (#363). Hourly, and
 * also while scanning is off, so switching it off does not strand them.
 *
 * Always removed, an hour after they were written:
 * - a copy whose version is gone, because its project was deleted for good
 * - a clean project file: it is in the project, or sending it again stores it
 *   from the upload without another scan
 *
 * Refused and unchecked copies wait for QUARANTINE_RETENTION_DAYS, an owner
 * decision. Unset or mistyped, they stay until their project is deleted for good. A
 * refusal outlives its copy, so the same file stays refused. An upload that was
 * never decided is forgotten with its copy and can start again.
 */
import type { Env } from "../env";
import { PROJECT_FILE_SOURCE } from "./file-scan";
import { QUARANTINE_PREFIX } from "./project-quarantine";

const HOUR = 3_600_000;
const MAX_PAGES = 40;
const BATCH = 50;
const identity = "project_id = ? AND tenant_id = ? AND source_id = ? AND revision = ? AND digest = ?";

export async function sweepQuarantine(
  env: Pick<Env, "DB" | "BUCKET" | "QUARANTINE_RETENTION_DAYS">, nowMs: number,
): Promise<{ removed: number; held: number; complete: boolean }> {
  const days = /^[1-9]\d{0,3}$/.test(env.QUARANTINE_RETENTION_DAYS ?? "") ? Number(env.QUARANTINE_RETENTION_DAYS) : null;
  const expired = days === null ? null : nowMs - days * 24 * HOUR;
  let removed = 0, held = 0, cursor: string | undefined;
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const page = await env.BUCKET.list({ prefix: QUARANTINE_PREFIX, cursor, include: ["customMetadata"] });
    const old = page.objects.filter((o) => o.uploaded.getTime() <= nowMs - HOUR);
    held += page.objects.length - old.length;
    for (let i = 0; i < old.length; i += BATCH) {
      const objects = old.slice(i, i + BATCH);
      const owner = objects.map(({ customMetadata: m = {} }) => [m.projectId ?? "", m.tenantId ?? "", m.sourceId ?? "", m.revision ?? "", m.digest ?? ""]);
      const rows = await env.DB.batch<{ state: string; updated_at: number }>(
        owner.map((ids) => env.DB.prepare(`SELECT state, updated_at FROM project_media_versions WHERE ${identity}`).bind(...ids)));
      const drop: string[] = [];
      for (let n = 0; n < objects.length; n++) {
        const row = rows[n].results[0];
        if (!row || (row.state === "released" && owner[n][2].startsWith(PROJECT_FILE_SOURCE))) drop.push(objects[n].key);
        else if (row.state !== "released" && expired !== null && row.updated_at <= expired) {
          // Undecided: forget the version first, and only if nobody has just tried again.
          const decided = row.state === "rejected" || row.state === "revoked";
          if (decided || (await env.DB.prepare(
            `DELETE FROM project_media_versions WHERE ${identity} AND updated_at <= ? AND state NOT IN ('released','rejected','revoked')`,
          ).bind(...owner[n], expired).run()).meta.changes) drop.push(objects[n].key);
        }
      }
      if (drop.length) await env.BUCKET.delete(drop);
      removed += drop.length;
      held += objects.length - drop.length;
    }
    if (!page.truncated) return { removed, held, complete: true };
    cursor = page.cursor;
  }
  console.warn("Quarantine sweep stopped before the end");
  return { removed, held, complete: false };
}
