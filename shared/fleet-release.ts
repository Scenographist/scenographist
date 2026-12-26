/** The signature on a worker bundle (#447), checked the same way by the review tool and by the control plane. */
export interface BundleStatement { schema: "scenographist.worker-bundle-signature/1"; bundleSha256: string; bytes: number; revision: string }
export interface BundleSignature { keyId: string; signature: string }
export interface TrustedKey { keyId: string; publicKey: string; revoked?: boolean }
/** No release key exists until the owner decides who holds one (D12). Changed only by a reviewed pull request. */
export const TRUSTED_KEYS: readonly TrustedKey[] = Object.freeze([]);

/** Exactly the bytes the key holder signs: JSON with sorted keys and no spaces. */
export const statementText = ({ schema, bundleSha256, bytes, revision }: BundleStatement) => JSON.stringify({ bundleSha256, bytes, revision, schema });

const decode = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
/** Why this signature does not count, or null. One revoked entry for a key outweighs any other. */
export async function signatureProblem(statement: BundleStatement, signature: BundleSignature | null, keys: readonly TrustedKey[] = TRUSTED_KEYS): Promise<string | null> {
  if (!signature) return "not signed";
  const key = keys.find(k => k.keyId === signature.keyId);
  if (!key) return "signed by a key that is not trusted";
  if (keys.some(k => k.keyId === signature.keyId && k.revoked)) return "signed by a revoked key";
  try {
    const imported = await crypto.subtle.importKey("raw", decode(key.publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, imported, decode(signature.signature), new TextEncoder().encode(statementText(statement))) ? null : "signature does not match this bundle";
  } catch { return "signature cannot be checked"; }
}
