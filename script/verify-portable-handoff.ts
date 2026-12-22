import { lstat, open, readFile, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve, sep } from "node:path";
import { readPortableApproval, verifyPortableHandoff } from "../shared/export/portable-handoff";

const [path, root, trustedDigest] = process.argv.slice(2);
if (!path || !root || !trustedDigest) throw new Error("Usage: node --import tsx script/verify-portable-handoff.ts INVENTORY.json PACKAGE_DIRECTORY TRUSTED_SHA256");
const inventoryStat = await lstat(path);
if (!inventoryStat.isFile() || inventoryStat.size > 256 * 1024) throw new Error("Invalid or oversized portable inventory");
const plan = await readPortableApproval(JSON.parse(await readFile(path, "utf8")), trustedDigest);
const base = await realpath(root);
const files = new Map<string, Uint8Array>();
let remaining = 128 * 1024 * 1024;
for (const f of plan.files) {
  const path = resolve(base, f.path);
  if (!path.startsWith(base + sep)) throw new Error("File is outside package");
  const actual = await realpath(path);
  if (actual !== path) throw new Error("Symlink encountered in package");
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size !== f.bytes || stat.size > remaining) throw new Error(`Invalid package member: ${f.path}`);
    const bytes = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await fd.read(bytes, used, bytes.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used !== stat.size) throw new Error(`Changed package member: ${f.path}`);
    remaining -= used;
    files.set(f.path, bytes.subarray(0, used));
  } finally {
    await fd.close();
  }
}
console.log(JSON.stringify(await verifyPortableHandoff(plan, trustedDigest, files), null, 2));
