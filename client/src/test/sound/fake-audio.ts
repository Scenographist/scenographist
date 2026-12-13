/** A recording stand-in for AudioContext: no sound, only the calls the preview makes. */
import type { AudioContextLike } from "@/lib/sound/preview";

export function fakeAudio() {
  const log: string[] = [];
  let time = 0;
  let nodes = 0;
  const connected = new Set<string>();
  const param = (name: string, value = 0) => {
    const p = {
      value,
      setValueAtTime(v: number, t: number) {
        if (!Number.isFinite(v)) throw new TypeError(`non-finite ${name}`);
        log.push(`${name}.set(${+v.toFixed(6)}@${t})`);
      },
      linearRampToValueAtTime(v: number, t: number) {
        if (!Number.isFinite(v)) throw new TypeError(`non-finite ${name}`);
        log.push(`${name}.ramp(${+v.toFixed(6)}@${+t.toFixed(6)})`);
      },
      cancelScheduledValues(t: number) {
        log.push(`${name}.cancel(${t})`);
      },
    };
    return p;
  };
  const node = (kind: string) => {
    const id = `${kind}${++nodes}`;
    return {
      id,
      connect(n: { id?: string }) {
        connected.add(id);
        log.push(`${id}->${n?.id ?? "destination"}`);
      },
      disconnect() {
        connected.delete(id);
        log.push(`${id}.disconnect`);
      },
    };
  };
  let closed = false;
  const ctx = {
    get currentTime() {
      return time;
    },
    sampleRate: 48000,
    destination: { id: "destination" },
    listener: Object.fromEntries(
      [
        "positionX",
        "positionY",
        "positionZ",
        "forwardX",
        "forwardY",
        "forwardZ",
        "upX",
        "upY",
        "upZ",
      ].map((k) => [k, param(`listener.${k}`)]),
    ) as unknown as AudioContextLike["listener"],
    createGain() {
      const n = node("gain");
      return { ...n, gain: param(`${n.id}.gain`, 1) };
    },
    createPanner() {
      const n = node("panner");
      return {
        ...n,
        panningModel: "",
        distanceModel: "",
        refDistance: 0,
        maxDistance: 0,
        rolloffFactor: 0,
        positionX: param(`${n.id}.x`),
        positionY: param(`${n.id}.y`),
        positionZ: param(`${n.id}.z`),
      };
    },
    createBufferSource() {
      const n = node("source");
      return {
        ...n,
        buffer: null as unknown,
        loop: false,
        start(when = 0, offset = 0) {
          log.push(`${n.id}.start(${when},${offset})`);
        },
        stop() {
          log.push(`${n.id}.stop`);
        },
      };
    },
    createBuffer(channels: number, frames: number, rate: number) {
      log.push(`buffer(${channels},${frames},${rate})`);
      return { copyToChannel() {} };
    },
    async resume() {
      log.push("resume");
    },
    async close() {
      closed = true;
      log.push("close");
    },
  };
  return {
    ctx: ctx as unknown as AudioContextLike & {
      createPanner(): ReturnType<typeof ctx.createPanner>;
    },
    log,
    connected,
    advance: (s: number) => (time += s),
    get closed() {
      return closed;
    },
  };
}
