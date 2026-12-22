import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReviewPage from "@/pages/review";
import type { CameraPose } from "@/components/studio/viewport";
import type { Scene } from "@shared/scene";

const pose: CameraPose = {
  position: { x: 6, y: 1.6, z: 4 },
  target: { x: 6, y: 1, z: -2 },
};

vi.mock("@/components/studio/viewport", () => ({
  Viewport: ({ onCamera }: { onCamera?: (camera: CameraPose) => void }) => {
    onCamera?.(pose);
    return <div aria-label="Scene viewport" />;
  },
}));

const scene: Scene = {
  id: "scene",
  projectId: "project",
  title: "Main stage",
  discipline: "stage",
  revision: 1,
  settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [],
};

class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: unknown[] = [];
  onopen?: () => void;
  onmessage?: (e: unknown) => void;
  onclose?: (e: { code: number; reason?: string }) => void;
  constructor() {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    if (this.readyState !== FakeSocket.OPEN) throw new DOMException("Still in CONNECTING state.", "InvalidStateError");
    this.sent.push(JSON.parse(data));
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  close() {}
}

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("matchMedia", () => ({ addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(
        Response.json(
          url.endsWith("/comments")
            ? { threads: [], decisions: [] }
            : {
                link: { access: "comment", takeName: "Take1", takeDate: "2026-12-04", sceneName: "Main stage" },
                scene,
                viewpoints: [],
                ar: {},
              },
        ),
      ),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  FakeSocket.instances = [];
});

it("sends the camera pose reported before the live socket opens", async () => {
  render(<ReviewPage token="t" />);
  expect(await screen.findByText("Main stage")).toBeTruthy();
  const socket = FakeSocket.instances.at(-1)!;
  expect(socket.sent).toEqual([]);
  act(() => socket.open());
  expect(socket.sent).toEqual([{ type: "presence", camera: pose }]);
});
