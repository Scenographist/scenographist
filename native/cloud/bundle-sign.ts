/**
 * The steps around a release signature (#447, D12). It holds no key and makes
 * none: the holder signs one small file with their own tool, elsewhere.
 *
 *   bundle-sign.ts statement <bundle.tar> <statement file>     builder: what is to be signed
 *   bundle-sign.ts attach <key id> <raw signature> <signature.json>
 *   bundle-sign.ts key <key id> <public key .pem>              prints the entry for TRUSTED_KEYS
 */
import { createPublicKey } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import type { BundleManifest } from './bundle';
import { readBundle, reviewBundle, statementBytes, statementFor, type TrustedKey } from './bundle-review';

const KEY_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
/** The bytes to sign. Refuses a bundle with any problem besides the missing signature, so that nobody is asked to sign one. */
export async function statementToSign(tar: Uint8Array): Promise<Buffer> {
  const { findings } = await reviewBundle(tar, null), other = findings.filter(f => f !== 'not signed');
  if (other.length) throw new Error(`This bundle must not be signed: ${other.join('; ')}`);
  return statementBytes(statementFor(tar, (JSON.parse(Buffer.from(readBundle(tar).get('bundle.json')!).toString()) as BundleManifest).revision));
}
export function trustedKeyFrom(keyId: string, pem: string): TrustedKey {
  if (!KEY_ID.test(keyId)) throw new Error('A key id is 3 to 64 lowercase letters, digits and dashes');
  if (/PRIVATE KEY/.test(pem)) throw new Error('This is a private key. It must never leave its holder: treat it as lost and make a new one.');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Only Ed25519 keys are accepted');
  return { keyId, publicKey: key.export({ format: 'jwk' }).x! };
}
export function signatureFile(keyId: string, raw: Uint8Array) {
  if (!KEY_ID.test(keyId)) throw new Error('A key id is 3 to 64 lowercase letters, digits and dashes');
  if (raw.length !== 64) throw new Error('An Ed25519 signature is exactly 64 bytes');
  return { keyId, signature: Buffer.from(raw).toString('base64url') };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , command, a, b, c] = process.argv;
  try {
    if (command === 'statement' && a && b) { await writeFile(b, await statementToSign(await readFile(a)), { flag: 'wx' }); console.log(`Give ${b} to the key holder.`); }
    else if (command === 'attach' && a && b && c) await writeFile(c, `${JSON.stringify(signatureFile(a, await readFile(b)))}\n`, { flag: 'wx' });
    else if (command === 'key' && a && b) console.log(JSON.stringify(trustedKeyFrom(a, await readFile(b, 'utf8'))));
    else { console.error('usage: bundle-sign.ts statement <bundle.tar> <file> | attach <key id> <raw signature> <signature.json> | key <key id> <public.pem>'); process.exitCode = 2; }
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
}
