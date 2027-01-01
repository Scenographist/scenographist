/**
 * Estimate lines for the components of a frozen take (#572). Moving an
 * estimate from take A to take B keeps the terms of every component that is
 * the same, and asks for a new price only where what is bought changed.
 */
import { MAX_ESTIMATE_LINES, type EstimateLine, type ProjectEstimate } from "./project-estimates";
import type { Component, ComponentCategory, ComponentField, RevisionDelta } from "./revision-components";

/** A new name or a new origin of the mesh is not another product. */
const PRICED: ComponentField[] = ["category", "size", "asset", "finish", "spec"];
const labelOf = (component: Component) => Array.from(component.item.trim()).slice(0, 100).join("").trim() || "Unnamed piece";
const isBlank = (line: EstimateLine) => !line.label && !line.quote && !line.componentId;

export interface TakeMove { estimate: ProjectEstimate; kept: number; reprice: string[]; added: number; removed: string[] }

/**
 * `delta` runs from the estimate's own take to the new one, or from the new
 * take to itself when the estimate has none yet. Lines written by hand stay.
 */
export function moveToTake(estimate: ProjectEstimate, delta: RevisionDelta, categories: ComponentCategory[], newId: () => string): TakeMove {
  const first = !estimate.take;
  if (estimate.take && (estimate.take.sceneId !== delta.sceneId || estimate.take.takeId !== delta.from.takeId))
    throw new RangeError("The comparison does not start at the take of this estimate");
  const changes = new Map(delta.lines.map(line => [line.id, line]));
  const reprice: string[] = [], removed: string[] = [];
  let kept = 0;
  const lines = estimate.lines.filter(line => !isBlank(line)).flatMap((line): EstimateLine[] => {
    if (line.componentId === undefined) return [line];
    const change = changes.get(line.componentId);
    if (!change?.after) { removed.push(line.label); return []; }
    const label = change.before && line.label === labelOf(change.before) ? labelOf(change.after) : line.label;
    if (!change.fields.some(field => PRICED.includes(field))) { kept++; return [{ ...line, label }]; }
    reprice.push(label);
    return [{ ...line, label, quote: null, leadDays: null }];
  });
  // A piece the owner left out of the estimate stays out.
  const fresh = delta.lines.filter(line => line.after && categories.includes(line.after.category) && (first || line.change === "added"));
  lines.push(...fresh.map(({ id, after }): EstimateLine => ({
    id: newId(), label: labelOf(after!), clientLabel: null, quantity: "1", unit: "each", quote: null, leadDays: null, internalNote: "", componentId: id,
  })));
  if (lines.length > MAX_ESTIMATE_LINES)
    throw new RangeError(`That makes ${lines.length} lines. An estimate holds ${MAX_ESTIMATE_LINES}. Choose fewer kinds of piece, or make a second estimate.`);
  if (!lines.length) throw new RangeError("This take has no piece of that kind to price.");
  return { estimate: { ...estimate, take: { sceneId: delta.sceneId, takeId: delta.to.takeId }, lines }, kept, reprice, added: fresh.length, removed };
}

/** Keep the lines and their terms, without the take. */
export function untieFromTake({ take: _take, ...estimate }: ProjectEstimate): ProjectEstimate {
  return { ...estimate, lines: estimate.lines.map(({ componentId: _component, ...line }) => line) };
}
