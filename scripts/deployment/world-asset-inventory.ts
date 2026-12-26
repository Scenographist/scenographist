/**
 * World asset inventory for the World API retirement (#1111): which worlds
 * have their files in our own storage and which still point at the provider.
 *
 * Read-only and offline. It reads two JSON files an operator exported from
 * the database and prints a report. It opens no connection, calls no provider
 * and writes nothing but its own output.
 *
 *   node --import tsx scripts/deployment/world-asset-inventory.ts --sql
 *   node --import tsx scripts/deployment/world-asset-inventory.ts --scenes scenes.json --jobs jobs.json [--json]
 *
 * Each file is either a plain array of rows or the output of
 * `wrangler d1 execute <database> --json --command "<query>"`. The exports
 * hold user ids and scene contents: keep them out of the repository.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  describeWorldAssetInventory,
  inventoryWorldAssets,
  type SceneRow,
  type WorldAssetInventory,
  type WorldJobRow,
} from "../../worker/services/worldAssetInventory";

/** The two SELECTs to export. Neither changes a row. */
export const INVENTORY_QUERIES = {
  scenes:
    "SELECT id, user_id, project_id, title, graph, deleted_at FROM scenes WHERE graph LIKE '%\"world\"%' OR id IN (SELECT scene_id FROM generation_jobs WHERE kind = 'world' AND scene_id IS NOT NULL)",
  jobs:
    "SELECT id, user_id, scene_id, object_id, kind, provider, status, output_keys, r2_key, thumbnail_key, created_at FROM generation_jobs WHERE kind = 'world'",
} as const;

/** Rows from a plain array, or from the list of result sets wrangler prints. */
export function rowsFrom(text: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's own message can quote the file; this one does not.
    throw new Error("An export is not valid JSON");
  }
  if (!Array.isArray(parsed)) throw new Error("Expected a JSON array");
  const sets = parsed.filter((p): p is { results: unknown[] } => Boolean(p) && typeof p === "object" && Array.isArray((p as { results?: unknown }).results));
  return sets.length && sets.length === parsed.length ? sets.flatMap((s) => s.results) : parsed;
}

const text = (v: unknown) => typeof v === "string";
const textOrNull = (v: unknown) => v === null || v === undefined || typeof v === "string";
function sceneRows(rows: unknown[]): SceneRow[] {
  return rows.map((row, i) => {
    const r = row as Record<string, unknown> | null;
    if (!r || !text(r.id) || !text(r.user_id) || !text(r.graph) || !textOrNull(r.deleted_at))
      throw new Error(`Scene row ${i + 1} lacks id, user_id, graph or deleted_at`);
    return r as unknown as SceneRow;
  });
}
function jobRows(rows: unknown[]): WorldJobRow[] {
  return rows.map((row, i) => {
    const r = row as Record<string, unknown> | null;
    if (!r || !text(r.id) || !text(r.user_id) || !text(r.kind) || !text(r.status) || !textOrNull(r.scene_id) || !textOrNull(r.object_id))
      throw new Error(`Job row ${i + 1} lacks id, user_id, kind, status, scene_id or object_id`);
    return r as unknown as WorldJobRow;
  });
}

/** The inventory from the text of the two exports. */
export function inventoryFromExports(scenesJson: string, jobsJson: string): WorldAssetInventory {
  return inventoryWorldAssets({ scenes: sceneRows(rowsFrom(scenesJson)), jobs: jobRows(rowsFrom(jobsJson)) });
}

export function main(argv = process.argv.slice(2), print: (line: string) => void = console.log): number {
  try {
    const { values } = parseArgs({
      args: argv,
      options: { scenes: { type: "string" }, jobs: { type: "string" }, json: { type: "boolean" }, sql: { type: "boolean" } },
      strict: true,
    });
    if (values.sql) {
      print(`-- scenes\n${INVENTORY_QUERIES.scenes};\n-- jobs\n${INVENTORY_QUERIES.jobs};`);
      return 0;
    }
    if (!values.scenes || !values.jobs) throw new Error("Give --scenes <file> and --jobs <file>, or --sql to print the queries");
    const report = inventoryFromExports(readFileSync(values.scenes, "utf8"), readFileSync(values.jobs, "utf8"));
    print(values.json ? JSON.stringify(report, null, 2) : describeWorldAssetInventory(report));
    return 0;
  } catch (error) {
    // The message names a file or a row number, never a row's contents.
    console.error(`World asset inventory stopped: ${error instanceof Error ? error.message : "unreadable input"}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main();
