export interface EvidenceOrigin {
  repository: string;
  testedSha: string;
  workflow: { path: string; runId: string; runAttempt: number; job: string };
  artifact: { name: string };
}
export interface TrustedEvidence extends EvidenceOrigin {
  digest: string;
  member: string;
}
export interface VerifiedEvidenceOrigin extends EvidenceOrigin {
  manifestDigest: string;
  member: string;
  memberDigest: string;
}
export function verifiedJsonMember(
  input: { manifest: unknown; bytes: Uint8Array },
  trusted: TrustedEvidence,
): { document: unknown; provenance: VerifiedEvidenceOrigin };
