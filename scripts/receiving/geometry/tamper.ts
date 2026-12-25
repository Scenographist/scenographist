// Changes a package receipt (#559) and a USDZ package (#560) one bit or field at a time. Usage: tamper.ts TREE PACKAGE.usdz
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const [tree, usdz] = process.argv.slice(2);
const { packageReceiptSchema, receiptDigest, verifyPackageReceipt } = await import(`${tree}/shared/export/package-receipt.ts`);
const { usdzMembers } = await import(`${tree}/shared/export/usdz.ts`);
type Files = Map<string, Uint8Array>;
const bytes = (s: string) => new TextEncoder().encode(s), sha = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");
const files: Files = new Map([["engine/scene.glb", bytes("glTF" + "x".repeat(60))], ["engine/manifest.json", bytes('{"a":1}')], ["naïve/ü.txt", bytes("é")], ["empty.txt", new Uint8Array(0)]]);
const receipt = packageReceiptSchema.parse({
  format: "scenographist.package-receipt/1", packageId: "exp_1", sequence: 1, issuedAt: "2026-12-23T00:00:00.000Z", recipient: "Workshop", purpose: "Fit check", receiver: null, requires: ["engine/scene.glb"],
  source: { sceneId: "s", revision: 3, take: { id: "t", number: 1, name: "A", sha256: "a".repeat(64) } }, writer: { release: null, profile: 2, settingsSha256: "b".repeat(64) }, pack: "engine", target: "godot4", units: "m",
  files: Array.from(files, ([path, b]) => ({ path, writer: "w", bytes: b.length, sha256: sha(b), format: "f", units: "m", fidelity: "exact" })), limitations: ["x"], receiverResult: "not run", productionApproval: "not given",
});
const digest = await receiptDigest(receipt);
// The digest again, without the app: keys sorted, no spaces.
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;
if (sha(JSON.stringify(sorted(receipt))) !== digest) throw new Error("receipt digest differs");
if (!(await verifyPackageReceipt(structuredClone(receipt), digest, files)).ok) throw new Error("intact package refused");
let caught = 0;
const missed: string[] = [];
const refuse = async (name: string, r: unknown, delivered: Files) => { let ok = false; try { ok = (await verifyPackageReceipt(r, digest, delivered)).ok; } catch { /* refused */ } if (ok) missed.push(name); else caught++; };
const but = (change: (m: Files) => void) => { const m = new Map(files); change(m); return m; };
for (const [path, b] of Array.from(files)) {
  for (let i = 0; i < b.length * 8; i++) { const c = b.slice(); c[i >> 3] ^= 1 << (i & 7); await refuse(`${path} bit ${i}`, receipt, but((m) => m.set(path, c))); }
  await refuse(`${path} missing`, receipt, but((m) => m.delete(path)));
  await refuse(`${path} in capitals`, receipt, but((m) => { m.delete(path); m.set(path.toUpperCase(), b); }));
}
await refuse("extra file", receipt, but((m) => m.set("x", bytes("1"))));
await refuse("another spelling of ü", receipt, but((m) => { m.delete("naïve/ü.txt"); m.set("naïve/ü.txt".normalize("NFD"), bytes("é")); }));
const leaves = (o: unknown, at: string[] = []): string[][] => o && typeof o === "object" ? Object.entries(o).flatMap(([k, v]) => leaves(v, [...at, k])) : [at];
for (const at of leaves(receipt)) {
  const r = structuredClone(receipt);
  const last = at.pop()!, o = at.reduce((v, k) => v[k], r as never) as Record<string, unknown>;
  o[last] = typeof o[last] === "number" ? (o[last] as number) + 1 : `${o[last] ?? ""}z`;
  await refuse(`field ${[...at, last].join(".")}`, r, files);
}
console.log(`receipt: ${caught} changes refused, accepted: ${missed.join(", ") || 0}`);
const whole = new Uint8Array(readFileSync(usdz)), members = usdzMembers(whole) as Files;
let held = 0, same = 0, wrong = 0, cut = 0;
for (let i = 0; i < whole.length * 8; i++) {
  const c = whole.slice(); c[i >> 3] ^= 1 << (i & 7);
  try { const m = usdzMembers(c) as Files; if (m.size === members.size && Array.from(m).every(([k, v]) => members.has(k) && !Buffer.compare(v, members.get(k)!))) same++; else wrong++; } catch { held++; }
}
for (let n = 0; n < whole.length; n++) try { usdzMembers(whole.slice(0, n)); } catch { cut++; }
console.log(`usdz: ${members.size} members; of ${whole.length * 8} one-bit changes ${held} held, ${same} left the members alone, ${wrong} read wrongly; ${cut} of ${whole.length} truncations held`);
if (missed.length || wrong || cut !== whole.length) process.exit(1);
