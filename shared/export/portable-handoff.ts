import { z } from "zod";
import { canonicalJson, sha256Hex } from "./take-publication";
import { usdzMembers } from "./usdz";

const FORMAT = "scenographist.portable-handoff/1";
const MAX_FILES = 256, MAX_DEPTH = 12, MAX_EDGES = 1024, MAX_BYTES = 128 * 1024 * 1024, MAX_TEXT = 4 * 1024 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const label = z.string().min(1).max(200);
const profile = z.object({
  recipient: label, purpose: label, receiverBuild: label.nullable(), profile: label,
  takeDigest: digest, revision: z.number().int().nonnegative().safe(), publicationSequence: z.number().int().positive().safe(),
  settingsDigest: digest, rightsDigest: digest,
}).strict();
const fileSpec = z.object({
  path: z.string().min(1).max(300), bytes: z.number().int().positive().max(MAX_BYTES), sha256: digest, writer: label,
}).strict();
const approved = z.object({
  qualification: profile, roots: z.array(fileSpec.shape.path).min(1).max(MAX_FILES), files: z.array(fileSpec).min(1).max(MAX_FILES),
}).strict();
export type PortableApproval = z.infer<typeof approved>;
type InventoryFile = PortableApproval["files"][number];

const gltfExtensions = new Set([
  "KHR_lights_punctual", "KHR_materials_unlit", "KHR_materials_emissive_strength", "KHR_materials_clearcoat",
  "KHR_materials_transmission", "KHR_materials_ior", "KHR_materials_volume", "KHR_materials_specular",
  "KHR_materials_sheen", "KHR_texture_transform", "KHR_mesh_quantization", "KHR_draco_mesh_compression",
  "KHR_texture_basisu", "EXT_texture_webp", "EXT_meshopt_compression", "EXT_mesh_gpu_instancing",
]);
const leaves = new Set(["bin", "png", "jpg", "jpeg", "ktx2", "wav", "mp3", "mp4", "mov", "cube", "ttf", "otf", "csv"]);
const suffix = (name: string) => name.split(".").pop()!.toLowerCase();
const unsafe = /[\\:%?#\[\]@\x00-\x1f\x7f]/;
const text = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
const bad = (path: string, reason: string): never => { throw new Error(`${path}: ${reason}`); };

function pathOf(value: string, owner?: string) {
  if (value.length > 300 || unsafe.test(value) || value.startsWith("/") || value !== value.normalize("NFC")) bad(value, "unsupported or unscoped dependency path");
  const scoped = owner ? owner.split("/").slice(0, -1) : [];
  for (const segment of value.split("/")) {
    if (owner && segment === ".") continue;
    if (owner && segment === ".." && scoped.length) { scoped.pop(); continue; }
    if (segment === "" || segment === ".." || segment.startsWith(".") || /[. ]$/.test(segment) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)) bad(value, "unsafe dependency path");
    scoped.push(segment);
  }
  if (!scoped.length) bad(value, "empty dependency path");
  return scoped.join("/");
}

function glbJson(bytes: Uint8Array, path: string, limit = MAX_TEXT, extraChunks = false) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== bytes.length || view.getUint32(16, true) !== 0x4e4f534a) bad(path, "invalid GLB 2 header");
  const length = view.getUint32(12, true), end = 20 + length;
  if (!length || length % 4 || length > limit || end > bytes.length) bad(path, "invalid or oversized GLB JSON chunk");
  if (end >= bytes.length) return { json: text(bytes.subarray(20, end)), bin: null };
  const binEnd = end + 8 > bytes.length ? Infinity : end + 8 + view.getUint32(end, true);
  // glTF lets a file carry further chunks after its binary one; a reader skips the ones it does not know.
  if (binEnd > bytes.length || view.getUint32(end + 4, true) !== 0x004e4942 || view.getUint32(end, true) % 4 ||
    (!extraChunks && binEnd !== bytes.length)) bad(path, "unsupported GLB chunk layout");
  return { json: text(bytes.subarray(20, end)), bin: bytes.subarray(end + 8, binEnd) };
}

const references = z.object({
  asset: z.object({ version: z.literal("2.0") }).passthrough(),
  buffers: z.array(z.object({ uri: z.string().optional(), byteLength: z.number().int().positive() }).passthrough()).max(MAX_FILES).optional(),
  images: z.array(z.object({ uri: z.string().optional(), bufferView: z.number().int().nonnegative().optional(), mimeType: z.string().optional() }).passthrough()).max(MAX_FILES).optional(),
  bufferViews: z.array(z.object({ buffer: z.number().int().nonnegative(), byteOffset: z.number().int().nonnegative().default(0), byteLength: z.number().int().positive() }).passthrough()).max(65536).optional(),
  extensionsUsed: z.array(z.string()).max(64).optional(), extensionsRequired: z.array(z.string()).max(64).optional(),
}).passthrough();
type Dependency = { value: string; expectedBytes?: number; packageRelative?: boolean };
function gltfDeps(path: string, bytes: Uint8Array): Dependency[] {
  const input = suffix(path) === "glb" ? glbJson(bytes, path) : { json: text(bytes), bin: null };
  const doc = references.parse(JSON.parse(input.json));
  // Also check extension dictionaries in case an undeclared extension appears in the document.
  const pending: unknown[] = [doc];
  const extensions = [...(doc.extensionsUsed ?? []), ...(doc.extensionsRequired ?? [])];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object") continue;
    if (!Array.isArray(current) && Object.hasOwn(current, "extensions")) {
      const value = (current as Record<string, unknown>).extensions;
      if (!value || typeof value !== "object" || Array.isArray(value)) bad(path, "invalid glTF extensions");
      extensions.push(...Object.keys(value as object));
    }
    for (const [key, value] of Object.entries(current)) if (key !== "extras") pending.push(value);
  }
  if (extensions.some(ext => !gltfExtensions.has(ext))) bad(path, "unsupported glTF extension in dependency verification");
  const files: Dependency[] = [];
  doc.buffers?.forEach((buffer, i) => {
    if (buffer.uri !== undefined) files.push({ value: buffer.uri, expectedBytes: buffer.byteLength });
    else if (i !== 0 || input.bin === null || input.bin.length < buffer.byteLength || input.bin.length - buffer.byteLength > 3) bad(path, "missing or invalid embedded binary buffer");
  });
  for (const image of doc.images ?? []) {
    if (image.uri !== undefined && image.bufferView === undefined) files.push({ value: image.uri });
    else if (image.uri !== undefined || image.bufferView === undefined) bad(path, "ambiguous image dependency");
    else {
      const view = doc.bufferViews?.[image.bufferView];
      const mime = image.mimeType;
      const extension = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpeg" : mime === "image/ktx2" ? "ktx2" : null;
      if (!view || view.buffer !== 0 || !input.bin || view.byteOffset + view.byteLength > (doc.buffers?.[0]?.byteLength ?? 0)
        || !extension) bad(path, "unsupported embedded texture storage");
      else textureBudget(`${path} image ${image.bufferView}.${extension}`, input.bin.subarray(view.byteOffset, view.byteOffset + view.byteLength));
    }
  }
  // The layout-side provider links are package-root relative by the writer's contract.
  if (Array.isArray(doc.nodes)) for (const node of doc.nodes) {
    const asset = node?.extras?.asset;
    if (node?.extras?.id && typeof asset === "string" && asset.startsWith("models/")) files.push({ value: asset, packageRelative: true });
  }
  return files;
}

/** Accepts the single-line asset tokens used by the USDA writer. Strings and comments have no file semantics here. */
function usdaDeps(path: string, bytes: Uint8Array, limit = MAX_FILES): Dependency[] {
  const source = text(bytes);
  if (!source.startsWith("#usda 1.0")) bad(path, "unsupported USD encoding");
  // Value clips name numbered files by a text template, not an asset path, so what it needs cannot be listed here.
  if (/\bstring\s+["']?templateAssetPath["']?\s*=/.test(source)) bad(path, "value clip template cannot be checked here");
  const tokens = /#[^\r\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^'\\]*(?:\\[\s\S][^'\\]*)*'|@([^@\r\n]+)@|[@'"]/g;
  const found: Dependency[] = [];
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(source))) {
    if (token[1]) found.push({ value: token[1] });
    else if (token[0].length === 1 && token[0] !== "#") bad(path, "unsupported or malformed USD asset token");
    if (found.length > limit) bad(path, "too many USD dependency references");
  }
  return found;
}

const usdzLeaves = new Set(["png", "jpg", "jpeg", "wav", "mp3"]);
/** Every reference inside a USDZ must land on one of its own members, and every member must be used. */
function usdzEdges(path: string, bytes: Uint8Array) {
  let members = new Map<string, Uint8Array>();
  try { members = usdzMembers(bytes); } catch (error) { bad(path, (error as Error).message); }
  const names = Array.from(members.keys()), seen = new Set<string>(), active = new Set<string>(), edges: { from: string; to: string }[] = [];
  const inside = (name: string) => `${path}[${name}]`;
  for (const name of names) if (pathOf(name) !== name) bad(inside(name), "unsafe dependency path");
  const visit = (name: string, depth: number) => {
    if (depth > MAX_DEPTH || active.has(name)) bad(inside(name), "dependency depth or cycle");
    if (seen.has(name)) return;
    const data = members.get(name) ?? bad(inside(name), "missing required dependency"), kind = suffix(name);
    if (kind === "usda") {
      if (data.length > MAX_TEXT) bad(inside(name), "dependency parser byte budget exceeded");
      active.add(name);
      for (const ref of usdaDeps(inside(name), data)) {
        const to = pathOf(ref.value, name);
        if (edges.length >= MAX_EDGES) bad(path, "dependency edge budget exceeded");
        edges.push({ from: inside(name), to: inside(to) });
        visit(to, depth + 1);
      }
      active.delete(name);
    } else if (!usdzLeaves.has(kind)) bad(inside(name), kind === "usdc" || kind === "usd" ? "binary USD layer cannot be checked here" : "unsupported dependency format");
    textureBudget(inside(name), data, kind);
    seen.add(name);
  };
  if (!["usda", "usdc", "usd"].includes(suffix(names[0]))) bad(path, "the first USDZ member is not a USD layer");
  visit(names[0], 0);
  for (const name of names) if (!seen.has(name)) bad(inside(name), "unreachable USDZ member");
  return edges;
}

const editorial = z.object({
  format: z.literal("scenographist.editorial-dependencies/1"),
  resources: z.array(z.object({ role: z.enum(["picture", "sound", "lut", "font"]), path: fileSpec.shape.path }).strict()).max(MAX_FILES),
}).strict();
const editorialSuffixes: Record<z.infer<typeof editorial>["resources"][number]["role"], string[]> = {
  picture: ["mp4", "mov"], sound: ["wav", "mp3"], lut: ["cube"], font: ["ttf", "otf"],
};

function editorialDeps(path: string, bytes: Uint8Array): Dependency[] {
  return editorial.parse(JSON.parse(text(bytes))).resources.map(resource => {
    if (!editorialSuffixes[resource.role].includes(suffix(resource.path))) bad(path, `unsupported ${resource.role} dependency`);
    return { value: resource.path };
  });
}

function textureBudget(path: string, bytes: Uint8Array, kind = suffix(path)) {
  if (!["png", "jpg", "jpeg", "ktx2"].includes(kind)) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const reject = () => bad(path, "invalid texture header or decoded size budget exceeded");
  let width = 0, height = 0;
  if (kind === "png") {
    if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) reject();
    width = view.getUint32(16); height = view.getUint32(20);
  } else if (kind === "ktx2") {
    if (bytes.length < 80 || view.getUint32(0) !== 0xab4b5458 || view.getUint32(4) !== 0x203230bb ||
      view.getUint32(8) !== 0x0d0a1a0a || view.getUint32(28, true) !== 0 ||
      view.getUint32(32, true) > 1 || view.getUint32(36, true) !== 1 || view.getUint32(40, true) > 15) reject();
    width = view.getUint32(20, true); height = view.getUint32(24, true);
  } else {
    if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) reject();
    for (let at = 2; at + 4 <= bytes.length && at < MAX_TEXT;) {
      if (bytes[at++] !== 0xff) break;
      while (bytes[at] === 0xff) at++;
      const marker = bytes[at++];
      if (marker === 0xda || marker === 0xd9 || at + 2 > bytes.length) break;
      const size = view.getUint16(at);
      if (size < 2 || at + size > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
        height = view.getUint16(at + 3); width = view.getUint16(at + 5);
        break;
      }
      at += size;
    }
  }
  // The verifier does not decompress inputs. Bound the announced 2D pixel count before any receiver reads it.
  if (!width || !height || width > 16384 || height > 16384 || width * height > 64 * 1024 * 1024) reject();
}

export async function readPortableApproval(raw: unknown, expectedDigest: string) {
  const plan = approved.parse(raw);
  const pinned = await sha256Hex(canonicalJson(plan));
  if (pinned !== digest.parse(expectedDigest)) throw new Error("Untrusted portable inventory");
  for (const file of plan.files) pathOf(file.path);
  return plan;
}

const webpSize = (bytes: Uint8Array): [number, number] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), tag = bytes.length < 30 ? "" : String.fromCharCode(...Array.from(bytes.subarray(0, 4)), ...Array.from(bytes.subarray(8, 16)));
  if (tag === "RIFFWEBPVP8X") return [1 + (view.getUint32(24, true) & 0xffffff), 1 + (view.getUint32(26, true) >>> 8)];
  if (tag === "RIFFWEBPVP8L") return [1 + (view.getUint32(21, true) & 0x3fff), 1 + ((view.getUint32(21, true) >>> 14) & 0x3fff)];
  if (tag === "RIFFWEBPVP8 ") return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff];
  return [0, 0];
};
/** What the first bytes say a picture is. Its label can be wrong, and a reader may go by either. */
const pictureType = (bytes: Uint8Array) => {
  const at = (from: number, ...value: number[]) => value.every((byte, i) => bytes[from + i] === byte);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb)) return "ktx2";
  return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50) ? "webp" : null;
};
const LABELLED: Record<string, string> = { "image/png": "png", "image/jpeg": "jpeg", "image/ktx2": "ktx2", "image/webp": "webp" };
const EXPORT_REFERENCES = 8192, EXPORT_TEXT = 32 * 1024 * 1024;
const dataUri = /^data:/i;
/**
 * Marks which mesh a box stands for. The package says when that mesh is not in it, and no reader has to open it.
 * It stays on one line: `\s` would read a run of blank lines again from each of them.
 */
const sourceMeshLabel = /^[ \t]*(?:custom[ \t]+)?asset[ \t]+scenographist:sourceMesh[ \t]*=[ \t]*@[^@\r\n]*@[ \t]*$/gm;

/**
 * What one file of a real export needs a reader to open (#560), as package
 * paths. Throws with the file and the reason when a reference leaves the
 * package, uses the network, or announces more pixels than any reader should
 * decode. Nothing is decoded or fetched. A USDZ must hold what its text layers
 * name. Formats that name no other file give an empty list, and so do the
 * provider copies that cannot be read here: an FBX, a binary USD layer, or a
 * USDZ this reader does not follow. The package says so (`uncheckedCopies`).
 */
export function packageDependencies(path: string, bytes: Uint8Array): string[] {
  const kind = suffix(path), found = new Set<string>();
  const need = (value: string) => {
    if (found.size >= EXPORT_REFERENCES) bad(path, "too many file references");
    found.add(pathOf(value, path));
  };
  if (kind === "usda") {
    if (bytes.length > EXPORT_TEXT) bad(path, "too large to check its file references");
    usdaDeps(path, new TextEncoder().encode(text(bytes).replace(sourceMeshLabel, "")), EXPORT_REFERENCES).forEach(ref => need(ref.value));
  } else if (kind === "usdz") {
    let members: Map<string, Uint8Array>;
    try { members = usdzMembers(bytes); } catch { return []; }
    for (const [name, data] of Array.from(members)) {
      const layer = `${path}[${name}]`;
      if (!["usda", "usd"].includes(suffix(name)) || new TextDecoder().decode(data.subarray(0, 5)) !== "#usda") { textureBudget(layer, data, suffix(name)); continue; }
      if (data.length > EXPORT_TEXT) bad(layer, "too large to check its file references");
      for (const ref of usdaDeps(layer, new TextEncoder().encode(text(data).replace(sourceMeshLabel, "")), EXPORT_REFERENCES)) {
        // `@tiles.<UDIM>.png@` stands for numbered pictures; one of them is enough to show they are inside.
        const [head, tail] = pathOf(ref.value, name).split("<UDIM>");
        const held = tail === undefined ? members.has(head) : Array.from(members.keys()).some((member) => member.startsWith(head) && member.endsWith(tail));
        if (!held) bad(layer, `it needs ${ref.value}, which is not in this USDZ`);
      }
    }
  } else if (kind === "glb" || kind === "gltf") {
    const { json, bin } = kind === "glb" ? glbJson(bytes, path, EXPORT_TEXT, true) : { json: text(bytes), bin: null };
    const doc = JSON.parse(json) as Record<string, unknown>;
    const list = (name: string) => Array.isArray(doc[name]) ? doc[name] as Record<string, unknown>[] : [];
    // Any `uri` counts, also one inside an extension this code does not know. `extras` holds labels, not files.
    const pending: unknown[] = [doc];
    while (pending.length) {
      const current = pending.pop();
      if (!current || typeof current !== "object") continue;
      for (const [key, value] of Object.entries(current)) {
        if (key === "uri" && typeof value === "string") { if (!dataUri.test(value)) need(value); }
        else if (key !== "extras") pending.push(value);
      }
    }
    for (const image of list("images")) {
      if (typeof image.bufferView !== "number") continue;
      const view = list("bufferViews")[image.bufferView], from = Number(view?.byteOffset ?? 0), length = Number(view?.byteLength ?? 0);
      if (!view || !bin || view.buffer !== 0 || !(from >= 0 && length > 0 && from + length <= bin.length)) bad(path, "a texture lies outside the file");
      const picture = bin!.subarray(from, from + length);
      const type = pictureType(picture) ?? LABELLED[String(image.mimeType)];
      if (type === "webp") {
        const [width, height] = webpSize(picture);
        if (!width || !height || width * height > 64 * 1024 * 1024) bad(path, "invalid texture header or decoded size budget exceeded");
      } else if (type) textureBudget(path, picture, type);
    }
  }
  return Array.from(found);
}

/** Verification has no resolver or network callback. The caller supplies only bytes already scoped to this approved inventory. */
export async function verifyPortableHandoff(raw: unknown, expectedDigest: string, supplied: ReadonlyMap<string, Uint8Array>) {
  const plan = await readPortableApproval(raw, expectedDigest);
  const pinned = expectedDigest;
  const index = new Map<string, InventoryFile>(), folded = new Set<string>();
  let total = 0;
  for (const file of plan.files) {
    if (pathOf(file.path) !== file.path || folded.has(file.path.toLowerCase())) bad(file.path, "ambiguous inventory identity");
    folded.add(file.path.toLowerCase());
    index.set(file.path, file);
    total += file.bytes;
    if (total > MAX_BYTES) bad(file.path, "package byte budget exceeded");
  }
  if (supplied.size !== index.size) throw new Error("Package inventory count differs from approved list");
  const fileBytes = new Map<string, Uint8Array>();
  for (const [path, rawBytes] of Array.from(supplied)) {
    const entry = index.get(path);
    if (!entry || rawBytes.length !== entry.bytes) bad(path, "missing approval or byte count mismatch");
    fileBytes.set(path, rawBytes.slice());
  }
  for (const [path, bytes] of Array.from(fileBytes)) if (await sha256Hex(bytes) !== index.get(path)!.sha256) bad(path, "file digest mismatch");

  const tailDepth = new Map<string, number>(), active = new Set<string>();
  const edges: { from: string; to: string }[] = [];
  function walk(path: string, depth: number): number {
    if (depth > MAX_DEPTH || active.has(path)) bad(path, "dependency depth or cycle");
    const memo = tailDepth.get(path);
    if (memo !== undefined) {
      if (memo + depth > MAX_DEPTH) bad(path, "dependency depth exceeded");
      return memo;
    }
    const bytes = fileBytes.get(path) ?? bad(path, "missing required dependency");
    active.add(path);
    const kind = suffix(path);
    if (["usda", "gltf", "json"].includes(kind) && bytes.length > MAX_TEXT) bad(path, "dependency parser byte budget exceeded");
    if (kind === "usdz") {
      const inner = usdzEdges(path, bytes);
      if (edges.length + inner.length > MAX_EDGES) bad(path, "dependency edge budget exceeded");
      edges.push(...inner);
    }
    const references = kind === "usda" ? usdaDeps(path, bytes)
      : kind === "glb" || kind === "gltf" ? gltfDeps(path, bytes)
      : kind === "json" ? editorialDeps(path, bytes)
      : leaves.has(kind) || kind === "usdz" ? [] : bad(path, "unsupported dependency format");
    textureBudget(path, bytes);
    let tail = 0;
    for (const ref of references) {
      const target = pathOf(ref.value, ref.packageRelative ? undefined : path);
      if (ref.expectedBytes !== undefined && fileBytes.has(target) && fileBytes.get(target)!.length !== ref.expectedBytes) bad(target, "glTF buffer length mismatch");
      if (edges.length >= MAX_EDGES) bad(path, "dependency edge budget exceeded");
      edges.push({ from: path, to: target });
      tail = Math.max(tail, 1 + walk(target, depth + 1));
    }
    active.delete(path);
    tailDepth.set(path, tail);
    return tail;
  }
  for (const path of plan.roots) walk(path, 0);
  if (tailDepth.size !== fileBytes.size) throw new Error("Approved package contains an unreachable dependency");
  return {
    format: FORMAT, inventoryDigest: pinned, qualification: plan.qualification, result: "offline_dependencies_verified",
    files: Array.from(tailDepth.keys()).sort(), edges, receiver: "unexecuted", productionApproval: "unverified",
  } as const;
}
