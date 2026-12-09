/**
 * File-name stems built from object ids (#160). An object id is any string of
 * 1 to 100 characters, and model-proposed ops can set it, so an id must never
 * reach a package path as-is: `models/../../evil.glb` would escape the folder
 * a ZIP is unpacked into, and `%`, `?` or `#` break the per-file URL. An id of
 * ordinary characters is used unchanged, so existing packages keep their
 * paths; any other id has each unsafe character replaced with `_` and a short
 * hash of the full id appended, so two ids cannot share a stem by accident.
 */
const UNSAFE = /[\/\\\x00-\x1f\x7f<>:"|?*%#]/;
const UNSAFE_ALL = new RegExp(UNSAFE.source, "g");

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function fileStem(id: string): string {
  if (!UNSAFE.test(id) && id !== "." && id !== "..") return id;
  return `${id.replace(UNSAFE_ALL, "_")}-${fnv1a(id)}`;
}
