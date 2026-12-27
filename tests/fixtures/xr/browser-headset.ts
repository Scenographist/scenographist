/**
 * An emulated headset for browser tests (#384). It is not a device: the test
 * sets every pose. It gives three.js a real framebuffer with one half per eye,
 * so a test can read back what each eye was shown.
 */
export interface EmulatedHeadset {
  sessions: number;
  ended: number;
  /** Head pose in the reference space: metres, and yaw in radians. */
  head: { x: number; y: number; z: number; yaw: number } | null;
  /** Controller ray in the reference space, as an origin and a pitch below level (radians) and yaw. */
  hand: { x: number; y: number; z: number; yaw: number; pitch: number };
  stick: number;
  refuse: boolean;
  /** The kind of session this device offers. */
  mode: "immersive-vr" | "immersive-ar";
  /** AR: the floor point under the middle of the screen, in the session's space, or null for no floor. */
  floor: { x: number; y: number; z: number } | null;
  frames: number;
  select(): void;
  /** The device moves the origin of its spaces, as after it finds itself again. */
  resetSpace(): void;
  /** Average RGB of a grid over each eye, from the last frame. */
  eyes(): { left: number[]; right: number[] };
  /** The last frame as a PNG, left eye first. */
  png(): string;
}

/** Runs in the page, before the app. Must not refer to anything outside itself. */
export function installEmulatedHeadset() {
  const WIDTH = 1024, HEIGHT = 512;
  const matrix = (x: number, y: number, z: number, yaw: number, pitch = 0) => {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    return new Float32Array([cy, 0, -sy, 0, sy * sp, cp, cy * sp, 0, sy * cp, -sp, cy * cp, 0, x, y, z, 1]);
  };
  const near = 0.05, far = 2000, f = 1 / Math.tan(Math.PI / 4);
  const projection = new Float32Array([f, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
  let gl: WebGL2RenderingContext, buffer: WebGLFramebuffer, pixels = new Uint8Array(WIDTH * HEIGHT * 4), current: Session | null = null;

  class Layer {
    framebuffer: WebGLFramebuffer; framebufferWidth = WIDTH; framebufferHeight = HEIGHT; ignoreDepthValues = false;
    constructor(_session: unknown, context: WebGL2RenderingContext) {
      gl = context;
      const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING), texture = gl.getParameter(gl.TEXTURE_BINDING_2D);
      buffer = gl.createFramebuffer()!;
      const colour = gl.createTexture(), depth = gl.createRenderbuffer();
      gl.bindTexture(gl.TEXTURE_2D, colour);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, WIDTH, HEIGHT);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, WIDTH, HEIGHT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colour, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
      this.framebuffer = buffer;
    }
    getViewport(view: { eye: string }) { return { x: view.eye === "left" ? 0 : WIDTH / 2, y: 0, width: WIDTH / 2, height: HEIGHT }; }
  }

  class Session extends EventTarget {
    renderState: Record<string, unknown> = {}; visibilityState = "visible"; frameRate = 60; enabledFeatures: string[] = [];
    gamepad = { axes: [0, 0, 0, 0], buttons: [] };
    source = { handedness: "right", targetRayMode: "tracked-pointer", targetRaySpace: "ray", gamepad: this.gamepad, profiles: [] };
    inputSources = [this.source];
    private queue = new Map<number, (time: number, frame: unknown) => void>(); private next = 1; private timer: number;
    constructor() {
      super();
      this.timer = window.setInterval(() => this.pump(), 1000 / 60);
      // At once, as a headset may: before the app has loaded its drawing code.
      setTimeout(() => this.dispatchEvent(Object.assign(new Event("inputsourceschange"), { added: [this.source], removed: [], session: this })), 0);
    }
    updateRenderState(state: object) { Object.assign(this.renderState, state); }
    spaces: EventTarget[] = [];
    async requestReferenceSpace(type: string) { const space = Object.assign(new EventTarget(), { type }); this.spaces.push(space); return space; }
    async requestHitTestSource() { return { cancel() {} }; }
    requestAnimationFrame(cb: (time: number, frame: unknown) => void) { this.queue.set(this.next, cb); return this.next++; }
    cancelAnimationFrame(id: number) { this.queue.delete(id); }
    async end() {
      if (current !== this) return;
      current = null; clearInterval(this.timer); headset.ended++;
      this.dispatchEvent(new Event("end"));
    }
    frame() {
      const { head, hand } = headset;
      const eye = (side: "left" | "right") => {
        const shift = side === "left" ? -0.032 : 0.032;
        return { eye: side, projectionMatrix: projection, transform: { matrix: matrix(head!.x + Math.cos(head!.yaw) * shift, head!.y, head!.z - Math.sin(head!.yaw) * shift, head!.yaw) } };
      };
      return {
        session: this,
        getViewerPose: () => head && {
          transform: { position: { x: head.x, y: head.y, z: head.z }, orientation: { x: 0, y: Math.sin(head.yaw / 2), z: 0, w: Math.cos(head.yaw / 2) } },
          views: [eye("left"), eye("right")],
        },
        getHitTestResults: () => headset.floor ? [{ getPose: () => ({ transform: { position: headset.floor!, matrix: matrix(headset.floor!.x, headset.floor!.y, headset.floor!.z, 0) } }) }] : [],
        getPose: () => ({ transform: { matrix: matrix(hand.x, hand.y, hand.z, hand.yaw, -hand.pitch) } }),
      };
    }
    private pump() {
      const callbacks = Array.from(this.queue.values()), frame = this.frame();
      this.queue.clear();
      this.gamepad.axes[2] = headset.stick;
      for (const callback of callbacks) callback(performance.now(), frame);
      if (!gl) return;
      const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, buffer);
      gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
      headset.frames++;
    }
  }

  const headset: EmulatedHeadset = {
    sessions: 0, ended: 0, head: { x: 0, y: 1.6, z: 0, yaw: 0 }, hand: { x: 0.2, y: 1.2, z: -0.2, yaw: 0, pitch: 0 }, stick: 0, refuse: false, frames: 0, mode: "immersive-vr", floor: { x: 0, y: 0, z: -1 },
    resetSpace() { current?.spaces.forEach((space) => space.dispatchEvent(new Event("reset"))); },
    select() { current?.dispatchEvent(Object.assign(new Event("select"), { inputSource: current.source, frame: current.frame() })); },
    eyes() {
      const read = (from: number) => {
        const out: number[] = [];
        for (let y = 8; y < HEIGHT; y += 16) for (let x = 8; x < WIDTH / 2; x += 16) {
          const i = (y * WIDTH + from + x) * 4;
          out.push(Math.round((pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3));
        }
        return out;
      };
      return { left: read(0), right: read(WIDTH / 2) };
    },
    png() {
      const canvas = document.createElement("canvas");
      canvas.width = WIDTH; canvas.height = HEIGHT;
      const flipped = new Uint8ClampedArray(pixels.length);
      for (let y = 0; y < HEIGHT; y++) flipped.set(pixels.subarray(y * WIDTH * 4, (y + 1) * WIDTH * 4), (HEIGHT - 1 - y) * WIDTH * 4);
      for (let i = 3; i < flipped.length; i += 4) flipped[i] = 255;
      canvas.getContext("2d")!.putImageData(new ImageData(flipped, WIDTH, HEIGHT), 0, 0);
      return canvas.toDataURL("image/png").split(",")[1];
    },
  };
  Object.defineProperty(navigator, "xr", { configurable: true, value: {
    isSessionSupported: async (mode: string) => mode === headset.mode,
    async requestSession(_mode: string, init?: { domOverlay?: { root: unknown } }) {
      if (headset.refuse) throw new DOMException("Cancelled", "NotAllowedError");
      headset.sessions++;
      current = new Session();
      if (headset.mode === "immersive-ar") Object.assign(current, { environmentBlendMode: "alpha-blend", ...(init?.domOverlay ? { domOverlayState: { type: "screen" } } : {}) });
      return current;
    },
  } });
  Object.defineProperty(window, "XRWebGLLayer", { configurable: true, value: Layer });
  Object.defineProperty(window, "XRWebGLBinding", { configurable: true, value: undefined });
  WebGL2RenderingContext.prototype.makeXRCompatible = async () => undefined;
  Object.assign(window, { emulatedHeadset: headset });
}
