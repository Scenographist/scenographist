/** Read the exact bytes of one JSON receipt against separately trusted CI metadata. */
import { createHash } from 'node:crypto';
import { decodeUtf8, parseJson, safePath } from './bounded-input.mjs';
import { verifyManifest } from './schemas.mjs';

const MAX_MEMBER_BYTES = 16 * 1024 * 1024;

/**
 * The collector supplies trusted metadata from the run and publishes the digest
 * separately from the artifact. An artifact cannot authenticate its own manifest.
 */
export function verifiedJsonMember({ manifest, bytes }, trusted) {
  if (!trusted || verifyManifest(manifest, trusted.digest).length) throw new Error('manifest verification failed');
  const { workflow, artifact } = manifest;
  if (manifest.repository !== trusted.repository || manifest.testedSha !== trusted.testedSha ||
    !trusted.workflow || ['path', 'runId', 'runAttempt', 'job'].some((key) => workflow[key] !== trusted.workflow[key]) ||
    artifact.name !== trusted.artifact?.name) throw new Error('artifact origin mismatch');
  if (typeof trusted.member !== 'string' || !safePath(trusted.member) || !(bytes instanceof Uint8Array) || bytes.length > MAX_MEMBER_BYTES)
    throw new Error('invalid evidence member');
  const member = manifest.members.find((item) => item.path === trusted.member);
  if (!member || member.size !== bytes.length || member.sha256 !== createHash('sha256').update(bytes).digest('hex'))
    throw new Error('evidence member mismatch');
  return {
    document: parseJson(decodeUtf8(bytes)),
    provenance: {
      repository: manifest.repository,
      testedSha: manifest.testedSha,
      workflow: { ...workflow },
      artifact: { name: artifact.name },
      manifestDigest: trusted.digest,
      member: member.path,
      memberDigest: member.sha256,
    },
  };
}
