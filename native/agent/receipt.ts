/**
 * The node's receipt key: made on the node when it enrols, kept in its
 * identity file, and never sent. It says which enrolled node reported a
 * result. It is not a release signing key (D12), and it is not attestation.
 */
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { fleetReceiptText, type FleetReceipt } from '../../shared/fleet';

export interface ReceiptKey { publicKey: string; privateKey: string }

export function createReceiptKey(): ReceiptKey {
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return { publicKey: jwk.x!, privateKey: jwk.d! };
}
export function signReceipt(receipt: FleetReceipt, { publicKey, privateKey }: ReceiptKey): string {
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: publicKey, d: privateKey } });
  return sign(null, Buffer.from(fleetReceiptText(receipt)), key).toString('base64url');
}
