/** The cable schedule file (#1151): one row per cable, then one total per type. */
import type { Scene } from "../scene";
import { csv, id, type Cell } from "../lens/experience/packs";
import { PLANNING_ONLY, cableRuns, cableTotals } from "./rigging";

export const CABLE_HEADER = ["Row", "Cable ID", "Cable", "Type", "From ID", "From", "To ID", "To", "Drawn length (m)", "Allowance (m)", "Total length (m)", "Unmeasured cables", "Questions", "Basis"];
const round = (v: number) => Number(v.toFixed(3));
export function cableScheduleCsv(scene: Pick<Scene, "objects">, source: string) {
  const runs = cableRuns(scene), basis = `${PLANNING_ONLY} Lengths run from object centre to object centre, plus the allowance. ${source}`;
  return csv(CABLE_HEADER, [
    ...runs.map((r): Cell[] => ["cable", id(r.id), r.name, r.type, r.fromId, r.from, r.toId, r.to, r.drawn === null ? null : round(r.drawn), r.allowance, r.length === null ? null : round(r.length), null, r.problems.join(" | ") || null, basis]),
    ...cableTotals(runs).map((t): Cell[] => ["total", null, `${t.count} cable${t.count === 1 ? "" : "s"}`, t.type, null, null, null, null, null, null, round(t.length), t.unmeasured, null, basis]),
  ]);
}
