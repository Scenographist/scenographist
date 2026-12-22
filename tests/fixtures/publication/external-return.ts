import fixture from "./frozen-take.json";
import { sceneSchema, type Scene } from "../../../shared/scene";
import { publishFrozenTake } from "../../../worker/services/export/take-publication";

export async function externalReturnFixture() {
  const original = sceneSchema.parse(fixture.snapshot);
  original.objects[0].name = "Bench";
  original.objects[1].name = "Bench";
  const { publication, files } = await publishFrozenTake(fixture.take, original);
  const current: Scene = { ...structuredClone(original), revision: original.revision + 1 };
  current.objects[0].position.x = 2.5;
  current.objects[0].material = "mat_steel";
  const returned = {
    format: "scenographist.external-return/1", sentDigest: publication.digest,
    mode: "editable", frame: "metres-y-up-right-xyz",
    objects: [
      { sourceId: "obj_chair", occurrenceId: "obj_chair", action: "observe", properties: { name: "Bench local" } },
      { sourceId: "obj_plinth", occurrenceId: "obj_plinth", action: "observe", properties: { name: "Bench returned", materialId: "mat_oak" } },
    ],
  };
  return { current, original, publication, files, returned };
}
