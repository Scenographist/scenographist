/**
 * Frozen-take publication (#145), publisher side. Builds the v1 manifest and
 * file bytes from a take's frozen snapshot with the existing writers: the
 * layout GLB (glb.ts) and the material assignments (materials.json, the
 * scene-materials contributor's output). Nothing is stored, sent or routed;
 * a live route or connector would be a separate, owner-gated change.
 */
import { materialManifest, surfaceMaterial } from "../../../shared/materials";
import { effectiveMaterialKey, paletteOf, type Scene } from "../../../shared/scene";
import {
  PUBLISHER_ENDPOINT,
  SOURCE_FRAME,
  TAKE_PUBLICATION,
  sealPublication,
  sha256Hex,
  type Publication,
  type PublicationManifest,
} from "../../../shared/export/take-publication";
import { drawnObjects, fidelityOf } from "./geometry";
import { writeLayoutGlb } from "./glb";

export interface FrozenTake {
  id: string;
  sceneId: string;
  number: number;
  name: string;
  sceneRevision: number;
  createdAt: string;
}

export class PublicationError extends Error {}

export async function publishFrozenTake(
  take: FrozenTake,
  snapshot: Scene,
): Promise<{ publication: Publication; files: Record<string, Uint8Array> }> {
  if (snapshot.id !== take.sceneId) throw new PublicationError("The snapshot is not this take's scene");
  if (snapshot.revision !== take.sceneRevision)
    throw new PublicationError("The snapshot revision is not the revision frozen into the take");
  const objects = drawnObjects(snapshot);
  if (!objects.length) throw new PublicationError("The take has no visible objects to publish");

  const encoder = new TextEncoder();
  const files: Record<string, Uint8Array> = { "engine/scene.glb": writeLayoutGlb(snapshot) };
  const writers: Record<string, { writer: string; fidelity: "exact" | "visual_only" }> = {
    "engine/scene.glb": { writer: "glb-engine", fidelity: fidelityOf(objects) },
  };
  if (snapshot.objects.some((o) => effectiveMaterialKey(snapshot, o) !== null)) {
    // Same bytes as the scene-materials contributor writes into every pack.
    files["materials.json"] = encoder.encode(JSON.stringify(materialManifest(snapshot), null, 2));
    writers["materials.json"] = { writer: "scene-materials", fidelity: fidelityOf(snapshot.objects) };
  }

  const palette = new Map((paletteOf(snapshot)?.materials ?? []).map((m) => [m.id, m]));
  const used = new Map<string, PublicationManifest["materials"][number]>();
  for (const o of objects) {
    const m = surfaceMaterial(snapshot, o);
    if (m) used.set(m.id, palette.get(m.id) ?? m);
  }

  const manifest: PublicationManifest = {
    contract: TAKE_PUBLICATION,
    source: {
      system: "scenographist-take",
      projectId: snapshot.projectId,
      sceneId: snapshot.id,
      takeId: take.id,
      takeNumber: take.number,
      takeName: take.name,
      sceneRevision: take.sceneRevision,
      frozenAt: take.createdAt,
    },
    publisher: { service: "scenographist", endpoint: PUBLISHER_ENDPOINT },
    frame: SOURCE_FRAME,
    objects: objects.map((o, layoutNode) => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      fidelity: o.provenance === "exact" && !o.asset ? "exact" : "visual_only",
      position_m: o.position,
      rotation_deg: o.rotation,
      size_m: { width: o.size.width, height: o.size.height, depth: o.size.depth },
      materialId: surfaceMaterial(snapshot, o)?.id ?? null,
      layoutNode,
      assetRef: o.asset,
    })),
    materials: [...used.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    files: await Promise.all(
      Object.keys(files)
        .sort()
        .map(async (path) => ({
          path,
          ...writers[path],
          bytes: files[path].byteLength,
          sha256: await sha256Hex(files[path]),
        })),
    ),
  };
  return { publication: await sealPublication(manifest), files };
}
