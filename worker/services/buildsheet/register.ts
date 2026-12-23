/**
 * Registers the cut list CSV with the Stage pack manifest of #20: one file per
 * build piece in the scene, with the piece's fidelity. The export handler calls
 * write() for one file per queue message.
 */
import { registerFileContributor } from "../export/registry";
import { cutListCsv } from "./csv";
import { piecesForScene } from "./sheet";

type Stored = Awaited<ReturnType<typeof piecesForScene>>;

export const cutListPath = (objectId: string) =>
  `cut-lists/${objectId.replace(/[^A-Za-z0-9._-]/g, "_")}.csv`;

registerFileContributor({
  id: "build-sheet-cut-lists",
  packs: ["stage"],
  load: (ctx) => piecesForScene(ctx.env, ctx.userId, ctx.sceneId),
  plan: (scene, extra) =>
    ((extra as Stored | undefined) ?? [])
      .filter((p) => scene.objects.some((o) => o.id === p.piece.object_id))
      .map((p) => ({
        path: cutListPath(p.piece.object_id),
        writer: "build-sheet-cut-lists",
        estimatedBytes: 300 + p.parts.length * 80,
        fidelity: p.piece.fidelity,
      })),
  write: async (path, scene, extra) => {
    const entry = ((extra as Stored | undefined) ?? []).find(
      (p) => cutListPath(p.piece.object_id) === path,
    );
    if (!entry) throw new Error(`No build piece for ${path}`);
    const object = scene.objects.find((o) => o.id === entry.piece.object_id);
    return cutListCsv({
      sceneTitle: scene.title,
      pieceName: object?.name ?? entry.piece.object_id,
      fidelity: entry.piece.fidelity,
      parts: entry.parts,
      dimensions: entry.checks.map((c) => ({
        key: c.dim_key,
        label: c.dim_key.replace(/_/g, " "),
        valueM: c.value_m,
        checked: !!c.checked,
      })),
    });
  },
});
