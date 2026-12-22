import { readFile, stat, writeFile } from "node:fs/promises";
import { buildOfflineAv, readOfflineAv, type OfflineAvInput } from "../shared/sound/offline-av";

// A local operator supplies authorized copies. This entry point has no network or equipment adapters.
const [action, first, second] = process.argv.slice(2);
if (!first || !second || (action !== "pack" && action !== "verify")) {
  throw new Error("Usage: node --import tsx script/offline-av.ts pack DESCRIPTOR.json OUTPUT.zip | verify INPUT.zip MANIFEST_SHA256");
}

const limit = 65 * 1024 * 1024;
let remaining = limit;
async function read(path: string) {
  const file = await stat(path);
  if (!file.isFile() || file.size > remaining) throw new Error("Input exceeds the local file budget");
  const bytes = await readFile(path);
  if (bytes.length > remaining) throw new Error("Input exceeds the local file budget");
  remaining -= bytes.length;
  return bytes;
}
if (action === "verify") {
  const result = await readOfflineAv(await read(first), second);
  console.log(JSON.stringify(result.manifest, null, 2));
} else {
  type Descriptor = Omit<OfflineAvInput, "stems" | "mix" | "picture"> & {
    stems: { assetId: string; version: number; path: string | null }[];
    mix?: { sha256: string; path: string };
    picture?: { sha256: string; path: string; mediaType: "video/mp4" | "video/webm" };
  };
  const descriptor = JSON.parse((await read(first)).toString("utf8")) as Descriptor;
  if (!Array.isArray(descriptor.stems) || descriptor.stems.length > 32) throw new Error("Expected up to 32 stem descriptors");
  const stems = [];
  for (const stem of descriptor.stems) {
    stems.push({ assetId: stem.assetId, version: stem.version, bytes: stem.path === null ? null : await read(stem.path) });
  }
  const mix = descriptor.mix && { sha256: descriptor.mix.sha256, bytes: await read(descriptor.mix.path) };
  const picture = descriptor.picture && { sha256: descriptor.picture.sha256, mediaType: descriptor.picture.mediaType, bytes: await read(descriptor.picture.path) };
  const result = await buildOfflineAv({ ...descriptor, stems, mix, picture });
  await writeFile(second, result.archive, { flag: "wx" });
  console.log(result.manifestDigest);
}
