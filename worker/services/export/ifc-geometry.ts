/** Bounded, explicit geometry contract for IFC. Exact shape reconstruction
 * does not confer BIM classification, structural suitability or measured truth. */
import {
  MAX_SCENE_OBJECTS,
  blockoutParams,
  stairSteps,
  steppedPlatformParamsSchema,
  type Scene,
  type SceneObject,
} from "../../../shared/scene";
import { TEMPLATES, steppedPlatformProblem } from "../buildsheet/templates";
import { drawnObjects, rotationMatrix } from "./geometry";
import { surfaceMaterial } from "../../../shared/materials";

export class IfcValidationError extends Error {}
export const IFC_NOTICE =
  "IFC contains generic building-element proxies with limited authored parametric geometry. No complete BIM classification, engineering verification, georeferencing, opening/host semantics or material-layer construction is supplied.";
export const MIN_IFC_DIMENSION = 1e-6;
const MAX_IFC_STEPS = 128;
export type IfcGeometry = {
  kind: "box" | "profile" | "proxy";
  profile?: [number, number][];
  warning?: string;
};

export function ifcGeometry(scene: Scene, object: SceneObject): IfcGeometry {
  const proxy = (reason: string): IfcGeometry => ({
    kind: "proxy",
    warning: `${object.name}: bounding-box proxy; ${reason}.`,
  });
  if (object.asset || object.provenance !== "exact")
    return proxy(
      "visual-only/generated geometry is not dimensionally verified",
    );
  if (
    object.kind === "wall" &&
    scene.objects.some(
      (child) => child.parentId === object.id && child.kind === "opening",
    )
  )
    return proxy("opening cuts and host relationships are unsupported");
  if (["box", "wall", "platform", "column"].includes(object.kind))
    return { kind: "box" };
  if (object.kind === "ramp") {
    const { depth: d, height: h } = object.size;
    return {
      kind: "profile",
      profile: [
        [-d / 2, -h / 2],
        [d / 2, -h / 2],
        [d / 2, h / 2],
      ],
    };
  }
  if (object.kind === "stair" || object.kind === "stepped_platform") {
    let count: number;
    let input = object;
    if (object.kind === "stair") {
      const parsed = blockoutParams.stair.safeParse(object.params);
      if (!parsed.success) return proxy("invalid stair parameters");
      count = stairSteps(object.size.height, parsed.data.riser);
      if (count > MAX_IFC_STEPS)
        return proxy(`stair exceeds ${MAX_IFC_STEPS} steps`);
      if (count * parsed.data.going > object.size.depth + 1e-6)
        return proxy("stair run exceeds its declared depth");
      input = {
        ...object,
        params: {
          ...parsed.data,
          going: Math.min(parsed.data.going, object.size.depth / count),
        },
      };
    } else {
      const parsed = steppedPlatformParamsSchema.safeParse(object.params);
      if (
        !parsed.success ||
        steppedPlatformProblem({ ...parsed.data, size: object.size })
      )
        return proxy("invalid stepped-platform parameters");
      count = parsed.data.steps;
    }
    // Shared deterministic build-sheet source, also used by existing CAD.
    const result = TEMPLATES[object.kind](input);
    if (
      Math.min(
        object.size.height / count,
        ...result.primitives.flatMap((p) => Object.values(p.size)),
      ) < MIN_IFC_DIMENSION
    )
      return proxy(
        "parametric features are below the supported one-micrometre export limit",
      );
    const profile: [number, number][] = [];
    for (const [z, y] of result.profile) {
      const point: [number, number] = [
          z - object.size.depth / 2,
          y - object.size.height / 2,
        ],
        previous = profile.at(-1);
      if (!previous || point.some((n, i) => Math.abs(n - previous[i]) > 1e-12))
        profile.push(point);
    }
    const area = profile.reduce((sum, p, i) => {
      const q = profile[(i + 1) % profile.length];
      return sum + p[0] * q[1] - q[0] * p[1];
    }, 0);
    if (!Number.isFinite(area) || Math.abs(area) < 1e-18)
      return proxy("parametric profile is degenerate");
    if (area < 0) profile.reverse();
    return { kind: "profile", profile };
  }
  return proxy(`unsupported ${object.kind} geometry`);
}

export function inspectIfc(scene: Scene) {
  if (scene.objects.length > MAX_SCENE_OBJECTS)
    throw new IfcValidationError("IFC object budget exceeded");
  const ids = new Set<string>(),
    objects = drawnObjects(scene),
    all = new Map(scene.objects.map((o) => [o.id, o]));
  const geometries = new Map<string, IfcGeometry>();
  let points = 0;
  for (const object of scene.objects) {
    if (ids.has(object.id))
      throw new IfcValidationError("IFC requires unique object identifiers");
    ids.add(object.id);
    const ancestors = new Set<string>([object.id]);
    let parent = object.parentId;
    while (parent && all.has(parent)) {
      if (ancestors.has(parent))
        throw new IfcValidationError("IFC hierarchy contains a cycle");
      ancestors.add(parent);
      parent = all.get(parent)!.parentId;
    }
  }
  for (const object of objects) {
    if (
      ![
        ...Object.values(object.position),
        ...Object.values(object.rotation),
        ...Object.values(object.size),
      ].every(Number.isFinite)
    )
      throw new IfcValidationError(
        `${object.name}: IFC transforms must be finite`,
      );
    if (!rotationMatrix(object.rotation).flat().every(Number.isFinite))
      throw new IfcValidationError(
        `${object.name}: rotation cannot be represented by the IFC exporter`,
      );
    if (
      Object.values(object.size).some(
        (n) => n < MIN_IFC_DIMENSION || n > 10_000,
      )
    )
      throw new IfcValidationError(
        `${object.name}: IFC dimensions must be between one micrometre and 10,000 metres`,
      );
    if (Object.values(object.position).some((n) => Math.abs(n) > 10_000_000))
      throw new IfcValidationError(
        `${object.name}: IFC position exceeds the supported coordinate frame`,
      );
    const geometry = ifcGeometry(scene, object);
    points += geometry.profile?.length ?? 0;
    if (points > 20_000)
      throw new IfcValidationError(
        "IFC parametric profile budget exceeds 20,000 points",
      );
    geometries.set(object.id, geometry);
  }
  return { objects, geometries };
}
export const IFC_SITE_NOTICE = "IFC includes the explicit projected datum and supported rectangular opening relationships. Other geometry may use proxies. This is coordination evidence and does not certify site survey or regulatory compliance.";
export const IFC_WALL_NOTICE = "IFC writes authored walls as IfcWall, with rectangular openings cut by IfcOpeningElement. Other objects are generic building-element proxies with limited authored parametric geometry. No door or window leaf, material layers, georeferencing or engineering verification is supplied. No complete BIM classification is supplied.";
type Inspected = ReturnType<typeof inspectIfc>;
export function ifcWarnings(scene: Scene, qualifiedOpenings?: ReadonlyMap<string, string>, bodies?: Inspected & { notice: string }) {
  const { objects, geometries } = bodies ?? inspectIfc(scene);
  const qualified = new Set(qualifiedOpenings ? [...Array.from(qualifiedOpenings.keys()), ...Array.from(qualifiedOpenings.values())] : []);
  return [
    bodies?.notice ?? (qualifiedOpenings ? IFC_SITE_NOTICE : IFC_NOTICE),
    ...(objects.some(
      (o) => Array.from(surfaceMaterial(scene, o)?.name ?? "").length > 255,
    )
      ? [
          "IFC native material labels use a 255-character prefix; full owner names are retained in material descriptions and MaterialName properties.",
        ]
      : []),
    ...(scene.objects.some((o) => o.kind === "part")
      ? [
          "Part meshes and material overrides are not baked into IFC proxy bodies or exported as native IFC material constituents.",
        ]
      : []),
    ...objects.flatMap((o) => {
      const warnings = !qualified.has(o.id) && geometries.get(o.id)!.warning
        ? [geometries.get(o.id)!.warning!]
        : [];
      if (o.parentId && !objects.some((parent) => parent.id === o.parentId))
        warnings.push(
          `${o.name}: parent is omitted from IFC; world placement and source parent identifier are retained.`,
        );
      return warnings;
    }),
  ];
}

/** File fidelity describes geometry, independently of its generic BIM class. */
export function ifcFidelity(scene: Scene, geometries = inspectIfc(scene).geometries): "exact" | "visual_only" {
  return Array.from(geometries.values()).every(
    (g) => g.kind !== "proxy",
  )
    ? "exact"
    : "visual_only";
}
