/**
 * Worker bundle for #447: one tar file, built only from inputs named by digest,
 * and addressed by its own SHA-256. The same manifest and inputs always give
 * the same bytes.
 *
 * This is the offline part. It stores nothing, signs nothing and has no
 * network access; the caller supplies the mirror. What may go into a real
 * bundle waits for D24, where it is built for D10b, and signing for D12.
 */
import { canonicalJson, sha256 } from './canonical';

export const BUNDLE_SCHEMA = 'scenographist.worker-bundle/1' as const;

export interface BundleManifest {
  schema: typeof BUNDLE_SCHEMA;
  revision: string;
  /** Every file in the bundle, sorted by path. */
  files: { path: string; bytes: number; sha256: string; executable: boolean }[];
  /** Recorded, but outside the digest: the provider controls both. */
  uncontrolled: { bootImage: string; driver: string };
}

const DIGEST = /^[0-9a-f]{64}$/;
/** Relative, no empty, '.' or '..' part, and short enough for one tar header. */
const PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9@._-]+(?:\/[A-Za-z0-9@._-]+)*$/;
const MANIFEST_PATH = 'bundle.json';

/** A list holding one good text looks like that text once it is turned into one. */
const matches = (pattern: RegExp, value: unknown) => typeof value === 'string' && pattern.test(value);

export function bundleProblems(raw: unknown): string[] {
  const m = (raw ?? {}) as Partial<BundleManifest>, errors: string[] = [];
  if (m.schema !== BUNDLE_SCHEMA) errors.push(`schema must be ${BUNDLE_SCHEMA}`);
  if (!matches(/^[a-z0-9][a-z0-9.-]{0,62}$/, m.revision)) errors.push('revision must be a lowercase identifier');
  if (!m.uncontrolled?.bootImage || !m.uncontrolled.driver) errors.push('uncontrolled must record the boot image and driver');
  if (!Array.isArray(m.files) || !m.files.length) return [...errors, 'files must list at least one input'];
  for (const f of m.files) {
    if (!matches(PATH, f?.path) || f.path.length > 99 || f.path === MANIFEST_PATH) errors.push(`invalid path ${f?.path}`);
    if (!matches(DIGEST, f?.sha256) || !Number.isSafeInteger(f?.bytes) || f.bytes < 0 || typeof f?.executable !== 'boolean') errors.push(`${f?.path} needs bytes, sha256 and executable`);
  }
  const paths = m.files.map(f => f?.path);
  if (paths.join('\n') !== [...new Set(paths)].sort().join('\n')) errors.push('files must be unique and sorted by path');
  return errors;
}

function tarEntry(path: string, bytes: Uint8Array, executable: boolean): Uint8Array[] {
  const header = Buffer.alloc(512), octal = (n: number, width: number) => n.toString(8).padStart(width - 1, '0') + '\0';
  header.write(path, 0);
  header.write(octal(executable ? 0o755 : 0o644, 8), 100);
  header.write(octal(0, 8) + octal(0, 8) + octal(bytes.byteLength, 12) + octal(0, 12), 108); // uid, gid, size, time
  header.write(' '.repeat(8) + '0', 148);
  header.write('ustar\x0000', 257);
  header.write(octal(header.reduce((sum, b) => sum + b, 0), 7) + ' ', 148);
  return [header, bytes, Buffer.alloc((512 - (bytes.byteLength % 512)) % 512)];
}

/** Builds the bundle. `mirror` returns the stored object with that digest, or null. */
export async function buildBundle(manifest: BundleManifest, mirror: (sha256: string) => Promise<Uint8Array | null>) {
  const problems = bundleProblems(manifest);
  if (problems.length) throw new Error(`Invalid bundle manifest: ${problems.join('; ')}`);
  const parts = tarEntry(MANIFEST_PATH, Buffer.from(canonicalJson(manifest)), false);
  for (const file of manifest.files) {
    const bytes = await mirror(file.sha256);
    if (!bytes) throw new Error(`${file.path} is not in the mirror`);
    if (bytes.byteLength !== file.bytes || sha256(bytes) !== file.sha256) throw new Error(`${file.path} does not match its digest`);
    parts.push(...tarEntry(file.path, bytes, file.executable));
  }
  const tar = Buffer.concat([...parts, Buffer.alloc(1024)]);
  return { tar, sha256: sha256(tar), bytes: tar.byteLength };
}

const registry = /\b(?:docker\.io|ghcr\.io|gcr\.io|quay\.io|public\.ecr\.aws|mcr\.microsoft\.com|nvcr\.io|registry\.npmjs\.org|registry\.yarnpkg\.com|pypi\.org|files\.pythonhosted\.org|huggingface\.co)\b|\b(?:docker|podman)\s+pull\b|\b(?:npm|pip3?)\s+(?:install|ci)\b|\bapt(?:-get)?\s+install\b/i;
/** Lines of a build or boot file that would reach a hosted registry. */
export const registryFindings = (source: string) => source.split('\n').flatMap((line, i) => (registry.test(line) ? [`line ${i + 1}: ${line.trim()}`] : []));
