import * as THREE from "three";

/** Release owned textures and their native image storage, deduplicating images. */
export function disposeTextures(textures: Iterable<THREE.Texture>) {
  const bitmaps = new Set<ImageBitmap>();
  for (const texture of Array.from(new Set(textures))) {
    texture.dispose();
    const images = Array.isArray(texture.source.data) ? texture.source.data : [texture.source.data];
    for (const image of images)
      if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) bitmaps.add(image);
  }
  bitmaps.forEach(bitmap => bitmap.close());
}

