import { ASSUMED_SIZES_KEY } from "@shared/assumed-sizes";
import type { SceneLog, SceneOp } from "@shared/scene";

const UNIT_NAMES = { metric: "metres", imperial: "feet & inches" } as const;
type Units = keyof typeof UNIT_NAMES;
const unitsOf = (value: unknown): Units =>
  (value as { units?: unknown } | null)?.units === "imperial" ? "imperial" : "metric";

/** The display units in force before `entry`, or undefined when the retained
 * history cannot say: older entries were trimmed, or a take or replacement
 * changed settings without listing them as an operation. */
function unitsBefore(log: SceneLog[], entry: SceneLog): Units | undefined {
  const earlier = log.filter((e) => e.revision < entry.revision).sort((a, b) => b.revision - a.revision);
  let expected = entry.revision - 1;
  for (const e of earlier) {
    if (e.revision !== expected || e.snapshotRequired) return undefined;
    expected--;
    for (const op of [...e.ops].reverse())
      if (op.type === "set scene setting" && op.key === "lens-arch") return unitsOf(op.value);
  }
  // Every scene is created without this setting, which reads as metres.
  return expected === 0 ? "metric" : undefined;
}

/** One line for an accepted batch. Display units are a shared scene setting
 * stored with the architecture settings (#839), so a change to them is named
 * with its previous and new value; other settings are named by key. `verb` says
 * an operation in other words than its own name. */
export function describeHistoryOps(log: SceneLog[], entry: SceneLog, name: (id: string) => string | undefined, verb = (type: SceneOp["type"]): string => type): string {
  let units: Units | undefined;
  return entry.ops
    .map((op) => {
      if (op.type === "set scene setting") {
        if (op.key === ASSUMED_SIZES_KEY) return "Assumed sizes updated";
        if (op.key !== "lens-arch") return `${verb(op.type)} ${op.key}`;
        const before = units ?? unitsBefore(log, entry), after = unitsOf(op.value);
        units = after;
        if (before === undefined) return `set architecture settings · display units ${UNIT_NAMES[after]}`;
        if (before === after) return "set architecture settings";
        return `display units ${UNIT_NAMES[before]} → ${UNIT_NAMES[after]} · labels only, sizes unchanged`;
      }
      const target = op.type === "add" ? op.object.name : "id" in op ? name(op.id) : undefined;
      return target ? `${verb(op.type)} ${target}` : verb(op.type);
    })
    .join(", ");
}
