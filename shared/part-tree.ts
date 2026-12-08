import type { SceneObject } from "./scene";
/** Parts inherit a mesh through part ancestors; an independent object is a boundary. */
export function partOwner(
  objects: SceneObject[],
  part: SceneObject,
): SceneObject | undefined {
  const seen = new Set<string>([part.id]);
  let parent = objects.find((o) => o.id === part.parentId);
  while (parent && !seen.has(parent.id)) {
    if (parent.kind !== "part" || parent.asset) return parent;
    seen.add(parent.id);
    parent = objects.find((o) => o.id === parent!.parentId);
  }
}
export function objectParts(objects: SceneObject[], objectId: string) {
  return objects.filter(
    (o) => o.kind === "part" && partOwner(objects, o)?.id === objectId,
  );
}
export function partVisible(objects: SceneObject[], part: SceneObject) {
  const seen = new Set<string>();
  let node: SceneObject | undefined = part;
  while (node && !seen.has(node.id)) {
    if (!node.visible || (node.kind === "part" && node.params.hidden === true))
      return false;
    if (node.kind !== "part") return true;
    seen.add(node.id);
    node = objects.find((o) => o.id === node!.parentId);
  }
  return false;
}
