import type { SceneObject } from "./scene";
/** Parts inherit a mesh through part ancestors; an independent object is a boundary. */
type PartNode=Pick<SceneObject,"id"|"kind"|"parentId"|"asset">;
export function partOwner<T extends PartNode>(
  objects: T[],
  part: T,
): T | undefined {
  const seen = new Set<string>([part.id]);
  let parent = objects.find((o) => o.id === part.parentId);
  while (parent && !seen.has(parent.id)) {
    if (parent.kind !== "part" || parent.asset) return parent;
    seen.add(parent.id);
    parent = objects.find((o) => o.id === parent!.parentId);
  }
}
export function objectParts<T extends PartNode>(objects: T[], objectId: string) {
  return objects.filter(
    (o) => o.kind === "part" && partOwner(objects, o)?.id === objectId,
  );
}
/** The optional index must describe the same scene as objects. */
export function partVisible(
  objects: SceneObject[],
  part: SceneObject,
  index?: ReadonlyMap<string, SceneObject>,
) {
  const seen = new Set<string>();
  let node: SceneObject | undefined = part;
  while (node && !seen.has(node.id)) {
    if (!node.visible || (node.kind === "part" && node.params.hidden === true))
      return false;
    if (node.kind !== "part") return true;
    seen.add(node.id);
    node = index
      ? index.get(node.parentId ?? "")
      : objects.find((o) => o.id === node!.parentId);
  }
  return false;
}
