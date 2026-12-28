import { effectiveMaterialKey, paletteOf, type Scene, type SceneObject } from "./scene";

/** A stable, readable surface colour for a legacy material name. */
export function defaultColor(name: string) {
  let h = 0;
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  // HSL(hue, 25%, 55%) to hex.
  const s = 0.25,
    l = 0.55,
    a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** Scene palette colours are sRGB; exchange PBR factors use linear RGB. */
export function linearColor(hex:string):number[] {
  return [1,3,5].map(i=>{const c=parseInt(hex.slice(i,i+2),16)/255;return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;});
}
/** How a surface looks whose material is a name and not a palette entry. */
export const unlistedMaterial = (name:string) => ({id:name,name,color:defaultColor(name),roughness:0.7,metalness:0});
/** Preview values only: never a certified physical material specification. */
export function surfaceMaterial(scene:Scene, object:SceneObject) {
  const id=effectiveMaterialKey(scene,object);
  if(id===null) return null;
  const material=paletteOf(scene)?.materials.find(m=>m.id===id);
  return material ?? unlistedMaterial(id);
}
export const SOURCE_MATERIAL_WARNING = 'Scene material assignments affect layout previews and metadata. Copied provider models retain their original baked textures and materials; part overrides are not baked into those files.';
export function materialManifest(scene:Scene) {
  return {schemaVersion:1,sceneId:scene.id,revision:scene.revision,palette:paletteOf(scene)?.materials??[],
    assignments:scene.objects.map(o=>({objectId:o.id,parentId:o.parentId,kind:o.kind,name:o.name,
      explicit:o.kind==='part'?(o.params.materialId??null):o.material,
      effective:effectiveMaterialKey(scene,o),material:surfaceMaterial(scene,o),provenance:o.provenance,
      ...(o.kind==='part'?{meshRef:o.params.meshRef,sourcePath:o.params.sourcePath??null,sourceNodeIndex:o.params.sourceNodeIndex??null}:{}),
    })),warnings:[SOURCE_MATERIAL_WARNING,'Layout geometry remains a proxy for generated assets. Material metadata does not establish fabrication suitability or native material bindings in every exchange format.']};
}
