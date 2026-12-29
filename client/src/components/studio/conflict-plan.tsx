/**
 * #556: where a blocked edit clashes, drawn in plan. View only.
 * The object is shown as it is, as asked, and at the closest value that passes.
 * Each state has its own line style and number, so none relies on colour.
 */
import { assessAuthoringRules } from "@shared/authoring-constraints";
import { resized } from "@shared/resize";
import type { Scene, SceneObject, SceneOp, SceneViolation } from "@shared/scene";
import { footprint } from "./object-list-model";

/** The object after the change. Moving or resizing one object never moves another. */
function changed(object: SceneObject, op: SceneOp | undefined): SceneObject | null {
  if (op?.type === "move" && op.id === object.id) return { ...object, position: op.position };
  if (op?.type === "resize" && op.id === object.id) return resized(object, op.size); // As it is saved: the base stays in place.
  return null;
}
type Box = ReturnType<typeof footprint>;
const same = (a: Box, b: Box) =>
  Math.max(Math.abs(a.minX - b.minX), Math.abs(a.maxX - b.maxX), Math.abs(a.minZ - b.minZ), Math.abs(a.maxZ - b.maxZ)) < 1e-6;
const rect = (b: Box) => ({ x: b.minX, y: b.minZ, width: Math.max(b.maxX - b.minX, 0.02), height: Math.max(b.maxZ - b.minZ, 0.02) });

export function ConflictPlan({ scene, asked, closest, violations }: { scene: Scene; asked: SceneOp; closest?: SceneOp; violations: SceneViolation[] }) {
  const target = scene.objects.find((object) => "id" in asked && object.id === asked.id);
  const wanted = target && changed(target, asked);
  if (!target || !wanted) return null;
  const now = footprint(target), want = footprint(wanted);
  // A change in height doesn't show in plan.
  if (same(now, want)) return null;
  const passing = changed(target, closest), pass = passing && footprint(passing);

  const proposed = scene.objects.map((object) => (object.id === target.id ? wanted : object));
  const { rules } = assessAuthoringRules({ settings: scene.settings, objects: proposed });
  const broken = rules.filter((rule) => rule.status === "violated");
  const met = rules.filter((rule) => rule.status === "satisfied");
  const involved = new Set([...violations.flatMap((item) => item.objectIds ?? []), ...broken.flatMap((rule) => rule.objectIds)]);
  const others = scene.objects.filter((object) => object.id !== target.id && object.visible && object.kind !== "world" && object.kind !== "part");
  const clashing = others.filter((object) => involved.has(object.id));
  const lines = broken.filter((rule) => rule.rule === "minimum-centre-distance").flatMap((rule) => {
    const [a, b] = rule.objectIds.map((id) => proposed.find((object) => object.id === id));
    return a && b ? [{ id: rule.ruleId, a: a.position, b: b.position }] : [];
  });

  const shown = [now, want, ...(pass ? [pass] : []), ...clashing.map(footprint)];
  const minX = Math.min(...shown.map((b) => b.minX)), maxX = Math.max(...shown.map((b) => b.maxX));
  const minZ = Math.min(...shown.map((b) => b.minZ)), maxZ = Math.max(...shown.map((b) => b.maxZ));
  const span = Math.max(maxX - minX, maxZ - minZ, 0.1), pad = span * 0.12;
  const { width, depth } = scene.bounds;
  const text = span * 0.06;
  const mark = (label: string, b: Box, className: string) => (
    <text x={(b.minX + b.maxX) / 2} y={b.minZ - text * 0.3} fontSize={text} textAnchor="middle" className={className}>{label}</text>
  );
  const name = target.name;
  return (
    <figure className="space-y-2" data-testid="conflict-plan">
      <svg role="img" aria-label={`Plan of the conflict. ${name} now, as asked${pass ? ", and at the closest value that passes" : ""}.${clashing.length ? ` Also involved: ${clashing.map((object) => object.name).join(", ")}.` : ""}`}
        viewBox={`${minX - pad} ${minZ - pad} ${maxX - minX + pad * 2} ${maxZ - minZ + pad * 2}`} preserveAspectRatio="xMidYMid meet"
        className="block max-h-56 w-full border bg-muted/30">
        <rect x={-width / 2} y={-depth / 2} width={width} height={depth} vectorEffect="non-scaling-stroke" className="fill-transparent stroke-border" />
        {others.map((object) => (
          <rect key={object.id} {...rect(footprint(object))} vectorEffect="non-scaling-stroke"
            className={involved.has(object.id) ? "fill-muted-foreground/30 stroke-foreground" : "fill-transparent stroke-border"} />
        ))}
        <rect data-state="now" {...rect(now)} vectorEffect="non-scaling-stroke" strokeDasharray="2 3" className="fill-transparent stroke-muted-foreground" />
        {pass && <rect data-state="closest" {...rect(pass)} vectorEffect="non-scaling-stroke" strokeDasharray="8 3" strokeWidth={2} className="fill-transparent stroke-primary" />}
        <rect data-state="asked" {...rect(want)} vectorEffect="non-scaling-stroke" strokeWidth={2} className="fill-destructive/20 stroke-destructive" />
        {lines.map((line) => (
          <line key={line.id} data-rule={line.id} x1={line.a.x} y1={line.a.z} x2={line.b.x} y2={line.b.z} vectorEffect="non-scaling-stroke" strokeWidth={2} className="stroke-destructive" />
        ))}
        {mark("1", now, "fill-muted-foreground")}
        {mark("2", want, "fill-foreground")}
        {pass && mark("3", pass, "fill-primary")}
      </svg>
      <figcaption className="space-y-1 text-xs text-muted-foreground">
        <p>Plan, audience at the bottom. {name}: 1 dotted, now · 2 solid, as asked{pass && " · 3 dashed, closest that passes"}.{clashing.length > 0 && ` Filled: ${clashing.map((object) => object.name).join(", ")}.`}</p>
        {met.length > 0 && <ul aria-label="Requirements still met">
          {met.map((rule) => <li key={rule.ruleId}>✓ Still met: {rule.requirement}.</li>)}
        </ul>}
      </figcaption>
    </figure>
  );
}
