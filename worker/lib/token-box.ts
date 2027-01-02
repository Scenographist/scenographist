/**
 * Encrypts a credential that must be sent to another service later, so it
 * cannot be stored as a hash. AES-256-GCM with CONNECTOR_TOKEN_KEY, 32 random
 * bytes in base64. The record's id and owner are bound in: ciphertext copied to
 * another row or account does not open.
 */
import type { Env } from "../env";

const VERSION = "v1";
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function boxKey(env: Pick<Env, "CONNECTOR_TOKEN_KEY">): Promise<CryptoKey | null> {
  let raw: Uint8Array;
  try {
    raw = decode((env.CONNECTOR_TOKEN_KEY ?? "").trim());
  } catch {
    return null;
  }
  if (raw.length !== 32) return null;
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const bound = (owner: { userId: string; recordId: string }) => new TextEncoder().encode(JSON.stringify([VERSION, owner.userId, owner.recordId]));

/** Null when no usable key is set: the caller must refuse, never store the token as it is. */
export async function sealToken(env: Pick<Env, "CONNECTOR_TOKEN_KEY">, owner: { userId: string; recordId: string }, token: string): Promise<string | null> {
  const key = await boxKey(env);
  if (!key) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(owner) }, key, new TextEncoder().encode(token));
  return [VERSION, encode(iv), encode(new Uint8Array(sealed))].join(".");
}

/** Null when the key is missing or has changed, or the text is not this record's. */
export async function openToken(env: Pick<Env, "CONNECTOR_TOKEN_KEY">, owner: { userId: string; recordId: string }, sealed: string): Promise<string | null> {
  const [version, iv, data] = sealed.split(".");
  const key = await boxKey(env);
  if (!key || version !== VERSION || !iv || !data) return null;
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(iv), additionalData: bound(owner) }, key, decode(data)));
  } catch {
    return null;
  }
}
