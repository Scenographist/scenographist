import { z } from 'zod';

const mm = z.number().finite().min(0).max(1e6);
const dimension = mm.positive();
const size = z.object({ width: dimension, length: dimension, thickness: dimension }).strict();
const turn = z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]);
const grain = z.enum(['width', 'length', 'none']);
const tolerance = z.object({ minus: mm, plus: mm }).strict();
const identified = z.string().trim().min(1).max(150);
export const fabricationInputSchema = z.object({
  units: z.literal('mm'),
  component: z.object({
    id: identified,
    size,
    packedSize: size,
    grain,
    allowedRotations: z.array(turn).min(1).max(4),
    tolerance: tolerance.nullable(),
    sequence: z.number().int().min(0).max(10000),
  }).strict(),
  stock: z.object({
    id: identified, size, grain, cutAllowancePerEdge: mm,
    tolerance: tolerance.nullable(),
    density: z.object({ kgM3: z.number().finite().positive().max(1e6), source: identified, evidence: z.enum(['measured', 'assumed']) }).strict().nullable(),
  }).strict(),
  connection: z.object({ nominalGap: mm, tolerance: tolerance.nullable(), minimumGap: mm }).strict().nullable(),
  access: z.object({
    turn: z.object({ width: dimension, length: dimension }).strict().nullable(),
    tool: z.object({ clearDiameter: mm, requiredDiameter: dimension, clearDepth: mm, requiredDepth: dimension }).strict().nullable(),
  }).strict().nullable(),
}).strict();

export type FabricationInput = z.infer<typeof fabricationInputSchema>;

/** A rectangular, single-part stock envelope and single turn/tool envelope.
 * Tolerances are worst-case independent bounds, in the declared millimetres.
 */
export function checkFabrication(raw: unknown, evaluatedVolumeM3: number) {
  if (!Number.isFinite(evaluatedVolumeM3) || evaluatedVolumeM3 <= 0) throw new Error('A positive evaluated solid volume is required');
  const input = fabricationInputSchema.parse(raw);
  const { component, stock } = input;
  const rotations = Array.from(new Set(component.allowedRotations)).sort((a, b) => a - b)
    .filter(angle => {
      const across = angle === 90 || angle === 270;
      const mapped = across && component.grain !== 'none' ? (component.grain === 'width' ? 'length' : 'width') : component.grain;
      return component.grain === 'none' || mapped === stock.grain;
    });
  const fit = (angle: number, add: number, lose: number) => {
    const across = angle === 90 || angle === 270;
    const trim = 2 * stock.cutAllowancePerEdge;
    return (across ? component.size.length : component.size.width) + trim + add <= stock.size.width - lose &&
      (across ? component.size.width : component.size.length) + trim + add <= stock.size.length - lose &&
      component.size.thickness + add <= stock.size.thickness - lose;
  };
  const nominalRotations = rotations.filter(angle => fit(angle, 0, 0));
  const stockTolerance = stock.tolerance, componentTolerance = component.tolerance;
  const boundedRotations = stockTolerance && componentTolerance
    ? rotations.filter(angle => fit(angle, componentTolerance.plus, stockTolerance.minus))
    : null;
  const gap = input.connection;
  const connection = gap ? {
    nominal: gap.nominalGap,
    minimum: gap.minimumGap,
    bounds: gap.tolerance ? [gap.nominalGap - gap.tolerance.minus, gap.nominalGap + gap.tolerance.plus] : null,
    guaranteed: gap.tolerance ? gap.nominalGap - gap.tolerance.minus >= gap.minimumGap : null,
  } : null;
  // Circumscribed circle of the packed rectangle, centred on the nominated
  // turn. It gives a conservative full-rotation swept envelope.
  const turnDiameter = Math.hypot(component.packedSize.width, component.packedSize.length);
  const turnSpace = input.access?.turn;
  const tool = input.access?.tool;
  const access = {
    turnDiameter,
    turnClear: turnSpace ? turnDiameter <= Math.min(turnSpace.width, turnSpace.length) : null,
    toolClear: tool ? tool.clearDiameter >= tool.requiredDiameter && tool.clearDepth >= tool.requiredDepth : null,
  };
  const holds = [
    ...(!nominalRotations.length ? ['nominal-stock'] : boundedRotations?.length === 0 ? ['bounded-stock'] : []),
    ...(connection && (connection.nominal < connection.minimum || connection.guaranteed === false) ? ['connection-gap'] : []),
    ...(access.turnClear === false ? ['turn-envelope'] : []),
    ...(access.toolClear === false ? ['tool-access'] : []),
  ];
  const missing = [
    ...(boundedRotations === null ? ['stock-and-component-tolerance'] : []),
    ...(connection?.guaranteed == null ? ['connection-tolerance'] : []),
    ...(access.turnClear === null ? ['turn-clearance'] : []),
    ...(access.toolClear === null ? ['tool-clearance'] : []),
    ...(!stock.density ? ['density'] : []),
  ];
  return {
    units: input.units,
    componentId: component.id, stockId: stock.id, sequence: component.sequence,
    nominalRotations, boundedRotations, connection, access, holds, missing,
    mass: stock.density ? { kg: evaluatedVolumeM3 * stock.density.kgM3, ...stock.density } : null,
    state: holds.length ? 'hold' : missing.length ? 'verify-on-site' : 'analytical-clear',
    physicalVerification: 'pending' as const,
  };
}
