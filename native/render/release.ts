/**
 * Output release (#391) through a port for S05's release gate and validated
 * storage (A2). Neither is published, so `LocalReleaseGate` is a local adapter
 * with the checks this recipe owes: an output becomes a usable link only after
 * it decodes, matches its metadata and checksum binding, and names the take it
 * is released into. Links are scoped to that take.
 */
import { createHash } from 'node:crypto';
import { verifyStill, type StillMetadata } from './still';

export interface ReleaseRequest { takeId: string; takeDigest: string; image: Uint8Array; metadata: StillMetadata }
export type ReleaseOutcome = { ok: true; link: { takeId: string; outputId: string } } | { ok: false; problems: string[] };
export interface OutputEntry { outputId: string; kind: 'preview' | 'final'; cameraId: string; cameraRevision: number; width: number; height: number; bytes: number; sha256: string; evidence: StillMetadata['evidence']; renderer: StillMetadata['renderer'] }

/** What the still recipe needs from S05. Not a release-gate protocol of its own. */
export interface ReleaseGate {
  release(request: ReleaseRequest): Promise<ReleaseOutcome>;
  /** Outputs released into one take: its output manifest. */
  outputs(takeId: string): Promise<OutputEntry[]>;
  /** Opens a released image from its originating take; any other take cannot resolve it. */
  open(takeId: string, outputId: string): Promise<{ image: Uint8Array; metadata: StillMetadata }>;
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export class LocalReleaseGate implements ReleaseGate {
  readonly source = 'local adapter: S05 release gate and A2 storage unpublished' as const;
  private store = new Map<string, Map<string, { image: Uint8Array; metadata: StillMetadata }>>();
  refused: { takeId: string; problems: string[] }[] = [];

  async release(r: ReleaseRequest): Promise<ReleaseOutcome> {
    const problems = verifyStill(r.image, r.metadata);
    if (r.metadata.take.takeId !== r.takeId || r.metadata.take.takeDigest !== r.takeDigest) problems.push('Output was rendered from a different take');
    if (r.metadata.evidence !== 'cpu-fixture') problems.push('Unknown evidence class');
    if (problems.length) { this.refused.push({ takeId: r.takeId, problems }); return { ok: false, problems }; }
    const outputId = `out-${sha(r.image).slice(0, 16)}`;
    const take = this.store.get(r.takeId) ?? new Map();
    take.set(outputId, { image: Uint8Array.from(r.image), metadata: structuredClone(r.metadata) });
    this.store.set(r.takeId, take);
    return { ok: true, link: { takeId: r.takeId, outputId } };
  }
  async outputs(takeId: string): Promise<OutputEntry[]> {
    return Array.from(this.store.get(takeId)?.entries() ?? []).map(([outputId, { metadata: m }]) => ({
      outputId, kind: m.profile, cameraId: m.camera.id, cameraRevision: m.camera.revision, width: m.width, height: m.height,
      bytes: m.output.bytes, sha256: m.output.sha256, evidence: m.evidence, renderer: m.renderer,
    })).sort((a, b) => (a.outputId < b.outputId ? -1 : 1));
  }
  async open(takeId: string, outputId: string) {
    const hit = this.store.get(takeId)?.get(outputId);
    if (!hit) throw new Error(`Output ${outputId} is not released in take ${takeId}`);
    if (sha(hit.image) !== hit.metadata.output.sha256) throw new Error('Stored output no longer matches its checksum');
    return { image: Uint8Array.from(hit.image), metadata: structuredClone(hit.metadata) };
  }
}
