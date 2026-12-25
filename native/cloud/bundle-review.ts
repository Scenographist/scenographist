/**
 * What must hold before a worker bundle can be approved for nodes (#447): the
 * tar is exactly what its manifest says, holds no secret, reaches no hosted
 * registry, and carries a signature from a trusted key.
 *
 * No release key exists. `TRUSTED_KEYS` is empty until the owner decides who
 * holds one (D12), so every review ends in quarantine for now. This code never
 * creates or reads a release key.
 *
 *   node --import tsx native/cloud/bundle-review.ts <bundle.tar> [signature.json]
 */
import { readFile } from 'node:fs/promises';
import { createPublicKey, verify } from 'node:crypto';
import { buildBundle, bundleProblems, registryFindings, type BundleManifest } from './bundle';
import { canonicalJson, sha256 } from './canonical';

export interface BundleStatement { schema: 'scenographist.worker-bundle-signature/1'; bundleSha256: string; bytes: number; revision: string }
export interface BundleSignature { keyId: string; signature: string }
/** Implemented by whatever holds the key: a hardware token, an offline machine or a service. */
export interface BundleSigner { keyId: string; sign(statement: Uint8Array): Promise<string> }
export interface TrustedKey { keyId: string; publicKey: string; revoked?: boolean }
export const TRUSTED_KEYS: readonly TrustedKey[] = Object.freeze([]);

export const statementBytes = (s: BundleStatement) => Buffer.from(canonicalJson(s));
export const statementFor = (tar: Uint8Array, revision: string): BundleStatement =>
  ({ schema: 'scenographist.worker-bundle-signature/1', bundleSha256: sha256(tar), bytes: tar.byteLength, revision });

export function signatureProblem(statement: BundleStatement, signature: BundleSignature | null, keys: readonly TrustedKey[] = TRUSTED_KEYS): string | null {
  if (!signature) return 'not signed';
  const key = keys.find(k => k.keyId === signature.keyId);
  if (!key) return 'signed by a key that is not trusted';
  if (keys.some(k => k.keyId === signature.keyId && k.revoked)) return 'signed by a revoked key';
  try {
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey } });
    return verify(null, statementBytes(statement), publicKey, Buffer.from(signature.signature, 'base64url')) ? null : 'signature does not match this bundle';
  } catch { return 'signature cannot be checked'; }
}

/** Reads the plain files of a tar made by buildBundle. Anything else is an error, not skipped. */
export function readBundle(tar: Uint8Array): Map<string, Uint8Array> {
  const bytes = Buffer.from(tar.buffer, tar.byteOffset, tar.byteLength), files = new Map<string, Uint8Array>();
  let at = 0;
  while (at + 512 <= bytes.length && bytes[at] !== 0) {
    const header = bytes.subarray(at, at + 512), text = (from: number, to: number) => header.toString('latin1', from, to).split('\0')[0];
    const name = text(0, 100), size = parseInt(text(124, 136), 8);
    if (header[156] !== 0x30 || text(345, 500)) throw new Error(`${name} is not a plain file`);
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > bytes.length) throw new Error(`${name} has an invalid size`);
    if (files.has(name)) throw new Error(`${name} appears twice`);
    files.set(name, bytes.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const SECRET_FILE = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.dev\.vars|id_(?:rsa|ed25519|ecdsa)|identity\.json|credentials(?:\.json)?|.*\.(?:pem|p12|pfx|key))$/i;
const SECRETS: [name: string, pattern: RegExp][] = [
  ['private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ['access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ['service token', /\b(?:sk|rk|hf|npm|xox[abp])[-_](?:live_|ant-|proj-)?[A-Za-z0-9_-]{24,}\b/],
  ['link with credentials', /https?:\/\/[^\s/:@"']+:[^\s/@"']+@/],
  ['signed link', /[?&]X-Amz-Signature=[0-9a-f]{64}/i],
];
/** Files that look like they hold a secret. Names the file and the kind, never the value. */
export const secretFindings = (files: Iterable<[string, Uint8Array]>): string[] => [...files].flatMap(([name, bytes]) => {
  const text = Buffer.from(bytes).toString('latin1');
  return [...(SECRET_FILE.test(name) ? [`${name}: private file name`] : []), ...SECRETS.filter(([, p]) => p.test(text)).map(([kind]) => `${name}: ${kind}`)];
});

/** Files read by hand whose only match is help text they print. Any other bytes are checked as usual. */
const READ_BY_HAND: Readonly<Record<string, string>> = {
  '2f822d544601dfff107f57d945b649d15c5bf6302595735a6bd9cdc7ee9669bd': 'Node 22.23.5 for Linux x64: advice after a failed native module',
  '0d1241812c443111d39475dfc66836003e9ef8b87e54d990dd67df29d20010e1': 'esbuild 0.25.12 lib/main.js: advice after a wrong-platform install',
};

export interface BundleReview { bundleSha256: string; state: 'approvable' | 'quarantined'; findings: string[] }
export async function reviewBundle(tar: Uint8Array, signature: BundleSignature | null, keys: readonly TrustedKey[] = TRUSTED_KEYS): Promise<BundleReview> {
  const bundleSha256 = sha256(tar), findings: string[] = [];
  const done = (): BundleReview => ({ bundleSha256, state: findings.length ? 'quarantined' : 'approvable', findings });
  let files: Map<string, Uint8Array>, manifest: BundleManifest;
  try {
    files = readBundle(tar);
    manifest = JSON.parse(Buffer.from(files.get('bundle.json') ?? '').toString()) as BundleManifest;
  } catch (e) { findings.push(`unreadable: ${(e as Error).message}`); return done(); }
  const problems = bundleProblems(manifest);
  if (problems.length) { findings.push(...problems); return done(); }
  // Building again from the same files must give the same bytes: nothing added, reordered or hidden after the end.
  const byDigest = new Map([...files.values()].map(bytes => [sha256(bytes), bytes]));
  const rebuilt = await buildBundle(manifest, async digest => byDigest.get(digest) ?? null).catch((e: Error) => { findings.push(e.message); return null; });
  if (rebuilt && rebuilt.sha256 !== bundleSha256) findings.push('the bundle is not what its manifest builds');
  findings.push(...secretFindings(files));
  for (const [name, bytes] of files) if (/\.(?:sh|ts|js|mjs|cjs|json|toml|ya?ml)$|^bin\//.test(name) && !(sha256(bytes) in READ_BY_HAND))
    findings.push(...registryFindings(Buffer.from(bytes).toString()).map(f => `${name}: hosted registry, ${f.split(':')[0]}`));
  const unsigned = signatureProblem(statementFor(tar, manifest.revision), signature, keys);
  if (unsigned) findings.push(unsigned);
  return done();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , tar, signature] = process.argv;
  const review = await reviewBundle(await readFile(tar), signature ? JSON.parse(await readFile(signature, 'utf8')) as BundleSignature : null);
  console.log(JSON.stringify(review, null, 2));
  process.exitCode = review.state === 'approvable' ? 0 : 1;
}
