import { readFile, stat } from "node:fs/promises";
import "../shared/registrations";
import { sceneSchema } from "../shared/scene";
import { compareExternalReturn, prepareExternalReturn } from "../shared/export/external-return";

const [sent, expectedDigest, current, returned, approval] = process.argv.slice(2);
if (!sent || !expectedDigest || !current || !returned) {
  throw new Error("Usage: node --import tsx script/compare-external-return.ts SENT.json TRUSTED_SHA256 CURRENT.json RETURN.json [APPROVAL.json]");
}
async function read(path: string): Promise<unknown> {
  const limit = 8 * 1024 * 1024;
  const info = await stat(path);
  if (!info.isFile() || info.size > limit) throw new Error("Invalid or oversized external return input");
  const bytes = await readFile(path);
  if (bytes.length > limit) throw new Error("Oversized external return input");
  return JSON.parse(bytes.toString("utf8"));
}
const liveScene = sceneSchema.parse(await read(current));
const rawSent = await read(sent), rawReturn = await read(returned);
const out = approval
  ? await prepareExternalReturn(rawSent, expectedDigest, liveScene, rawReturn, await read(approval))
  : await compareExternalReturn(rawSent, expectedDigest, liveScene, rawReturn);
console.log(JSON.stringify(out, null, 2));
