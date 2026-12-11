/**
 * A WebXR-shaped mock for X1/X2 tests. No device, camera or location is touched:
 * frames and poses are pushed by the test.
 */
import type { FrameLike, PoseLike, SessionLike, XrSystemLike } from '../../../shared/xr/vr-session';
import type { Space } from '../../../shared/xr/navigation';

export class MockSession implements SessionLike {
  ended = false;
  frameRate: number;
  visibilityState: 'visible' | 'hidden' = 'visible';
  readonly listeners = new Map<string, Set<() => void>>();
  added = 0; removed = 0;
  private raf: ((t: number, f: FrameLike) => void) | null = null;
  constructor(private readonly spaces: readonly Space[], hz = 90) { this.frameRate = hz; }
  async requestReferenceSpace(type: Space) { if (!this.spaces.includes(type)) throw new Error(`NotSupportedError: ${type}`); return { type }; }
  requestAnimationFrame(cb: (t: number, f: FrameLike) => void) { this.raf = cb; return 1; }
  addEventListener(type: string, cb: () => void) { const s = this.listeners.get(type) ?? new Set(); s.add(cb); this.listeners.set(type, s); this.added++; }
  removeEventListener(type: string, cb: () => void) { this.listeners.get(type)?.delete(cb); this.removed++; }
  get listenerCount() { return Array.from(this.listeners.values()).reduce((n, s) => n + s.size, 0); }
  async end() { if (this.ended) return; this.ended = true; this.listeners.get('end')?.forEach((cb) => cb()); }
  /** Deliver one display frame with this viewer pose (null: tracking lost). */
  frame(time: number, pose: PoseLike | null) { const cb = this.raf; this.raf = null; cb?.(time, { getViewerPose: () => pose }); }
  hide() { this.visibilityState = 'hidden'; this.listeners.get('visibilitychange')?.forEach((cb) => cb()); }
}

export class MockXr implements XrSystemLike {
  sessions: MockSession[] = [];
  requests = 0;
  constructor(private readonly opts: { supported?: boolean; refuse?: boolean; spaces?: Space[]; hz?: number } = {}) {}
  async isSessionSupported() { return this.opts.supported ?? true; }
  async requestSession() {
    this.requests++;
    if (this.opts.refuse) throw new DOMException('User cancelled', 'NotAllowedError');
    const s = new MockSession(this.opts.spaces ?? ['local-floor', 'local', 'viewer'], this.opts.hz);
    this.sessions.push(s);
    return s;
  }
  get last() { return this.sessions[this.sessions.length - 1]; }
}

export const pose = (x: number, y: number, z: number, yaw = 0): PoseLike =>
  ({ transform: { position: { x, y, z }, orientation: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) } } });
