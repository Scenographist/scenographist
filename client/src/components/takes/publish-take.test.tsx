import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Take } from "@shared/takes";
import { getQueryFn } from "@/lib/queryClient";
import {
  PublishTake,
  frameText,
  type PublicationPreview,
} from "./publish-take";

const take: Take = {
  id: "t3",
  sceneId: "scene",
  parentTakeId: null,
  number: 3,
  name: "Low truss",
  summary: "",
  sceneRevision: 12,
  thumbnailKey: null,
  thumbnailUrl: null,
  author: "You",
  createdAt: "2026-12-01T10:00:00.000Z",
  current: false,
  approved: false,
};
const frame = {
  units: "metres",
  upAxis: "Y",
  handedness: "right",
  rotation: { units: "degrees", order: "XYZ" },
};
const base: PublicationPreview = {
  takeId: "t3",
  sceneId: "scene",
  takeNumber: 3,
  takeName: "Low truss",
  sceneRevision: 12,
  frozenAt: "2026-12-01T10:00:00.000Z",
  frame,
  paths: ["engine/scene.glb", "materials.json"],
  objects: [
    { id: "a", name: "Chair", kind: "box", fidelity: "exact" },
    { id: "b", name: "Scanned sofa", kind: "mesh", fidelity: "visual_only" },
  ],
  materials: [{ id: "oak", name: "Oak" }],
  package: null,
  pendingPackage: null,
  published: null,
  blocked:
    "Take 3 has no finished engine package. Export the take (engine) first.",
};

type Reply = { status?: number; body?: unknown } | Promise<never>;
let replies: Record<string, Reply | Reply[]>;
let calls: { method: string; url: string; body: unknown }[];
const PREVIEW = "GET /api/takes/t3/publication/preview";
beforeEach(() => {
  calls = [];
  replies = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      let reply = replies[`${method} ${url}`] ?? { body: {} };
      // A list answers in turn and then keeps its last answer.
      if (Array.isArray(reply))
        reply = reply.length > 1 ? reply.shift()! : reply[0];
      if (reply instanceof Promise) return reply;
      return new Response(JSON.stringify(reply.body ?? {}), {
        status: reply.status ?? 200,
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup(onClose = () => {}) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        queryFn: getQueryFn({ on401: "throw" }),
        retry: false,
        staleTime: Infinity,
      },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <PublishTake take={take} onClose={onClose} />
    </QueryClientProvider>,
  );
  return screen.findByRole("region", {
    name: "Publish Take 3 · Low truss to an editor",
  });
}
const publishButton = () =>
  screen.getByRole("button", { name: "Publish Take 3" }) as HTMLButtonElement;
const posts = () => calls.filter((c) => c.method === "POST");

it("states the frame in words", () => {
  expect(frameText(frame)).toBe(
    "metres, Y up, right-handed; rotations in degrees, XYZ order",
  );
});

it("shows source, frame, files, objects, proxies, materials and no receiver before anything is written", async () => {
  replies[PREVIEW] = {
    body: {
      ...base,
      package: { id: "pkg", createdAt: "2026-12-02T10:00:00.000Z" },
      blocked: null,
    },
  };
  const region = await setup();
  await within(region).findByText(/scene revision 12/);
  expect(region.textContent).toContain(
    "Take 3 · Low truss · scene revision 12",
  );
  expect(region.textContent).toContain("metres, Y up, right-handed");
  expect(region.textContent).toContain("engine/scene.glb, materials.json");
  expect(region.textContent).toContain("2 (1 exact, 1 proxies)");
  expect(within(region).getByLabelText("Proxy names").textContent).toBe(
    "Scanned sofa",
  );
  expect(region.textContent).toContain("1: Oak");
  expect(region.textContent).toContain(
    "None named. The receipt records no target.",
  );
  expect(publishButton().disabled).toBe(false);
  expect(posts()).toHaveLength(0);
});

it("with no finished engine package: Publish is off with the next step, and Export queues the take's engine package", async () => {
  replies[PREVIEW] = [
    { body: base },
    {
      body: {
        ...base,
        pendingPackage: { id: "pkg", status: "queued" },
        blocked: "Take 3's engine export is queued. Publish when it finishes.",
      },
    },
  ];
  replies["POST /api/scenes/scene/exports"] = {
    status: 202,
    body: { id: "pkg", status: "queued" },
  };
  await setup();
  await screen.findByText(/Export the take \(engine\) first/);
  expect(publishButton().disabled).toBe(true);
  expect(publishButton().getAttribute("aria-describedby")).toBe(
    "publish-why-t3",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Export Take 3 (engine)" }),
  );
  await screen.findByText(
    /engine export is queued\. Publish when it finishes\./,
  );
  expect(posts()).toEqual([
    {
      method: "POST",
      url: "/api/scenes/scene/exports",
      body: { kind: "engine", options: { takeId: "t3" } },
    },
  ]);
  expect(
    screen.queryByRole("button", { name: "Export Take 3 (engine)" }),
  ).toBeNull();
  expect(publishButton().disabled).toBe(true);
});

it("checks again while the export runs, and turns Publish on when the package finishes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  replies[PREVIEW] = [
    {
      body: {
        ...base,
        pendingPackage: { id: "pkg", status: "running" },
        blocked: "Take 3's engine export is running. Publish when it finishes.",
      },
    },
    {
      body: {
        ...base,
        package: { id: "pkg", createdAt: "2026-12-02T10:00:00.000Z" },
        blocked: null,
      },
    },
  ];
  await setup();
  await screen.findByText(/engine export is running/);
  expect(publishButton().disabled).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2100);
  });
  await waitFor(() => expect(publishButton().disabled).toBe(false));
  expect(calls.filter((c) => c.url.endsWith("/preview")).length).toBe(2);
});

it("publishes once: applied, then a second click reports unchanged; the file drop link appears", async () => {
  const ready = {
    ...base,
    package: { id: "pkg", createdAt: "2026-12-02T10:00:00.000Z" },
    blocked: null,
  };
  const published = {
    ...ready,
    published: {
      publicationId: "pub_1",
      digest: "d",
      publishedAt: "2026-12-02T11:00:00.000Z",
    },
  };
  replies[PREVIEW] = [{ body: ready }, { body: published }];
  replies["POST /api/takes/t3/publication"] = [
    {
      status: 201,
      body: {
        status: "applied",
        publicationId: "pub_1",
        archiveUrl: "/api/takes/t3/publication/archive",
      },
    },
    {
      status: 200,
      body: {
        status: "unchanged",
        publicationId: "pub_1",
        archiveUrl: "/api/takes/t3/publication/archive",
      },
    },
  ];
  await setup();
  await waitFor(() => expect(publishButton().disabled).toBe(false));
  fireEvent.click(publishButton());
  await screen.findByText("Published Take 3 as pub_1.");
  await screen.findByText(/Publishing again changes nothing\./);
  const link = screen.getByRole("link", { name: "Download file drop" });
  expect(link.getAttribute("href")).toBe("/api/takes/t3/publication/archive");
  fireEvent.click(publishButton());
  await screen.findByText("Unchanged: Take 3 was already published as pub_1.");
  expect(posts().map((c) => c.url)).toEqual([
    "/api/takes/t3/publication",
    "/api/takes/t3/publication",
  ]);
});

it("a refusal shows the server's next step and keeps the sheet open", async () => {
  replies[PREVIEW] = {
    body: {
      ...base,
      package: { id: "pkg", createdAt: "2026-12-02T10:00:00.000Z" },
      blocked: null,
    },
  };
  replies["POST /api/takes/t3/publication"] = {
    status: 409,
    body: {
      error:
        "materials.json is listed for take 3 but package pkg has not stored it. Export the take (engine) again, then publish.",
    },
  };
  await setup();
  await waitFor(() => expect(publishButton().disabled).toBe(false));
  fireEvent.click(publishButton());
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Publish refused: materials.json is listed for take 3 but package pkg has not stored it. Export the take (engine) again, then publish.",
  );
  expect(screen.queryByRole("link", { name: "Download file drop" })).toBeNull();
});

it("Close hands back to the panel", async () => {
  replies[PREVIEW] = { body: base };
  const onClose = vi.fn();
  await setup(onClose);
  fireEvent.click(await screen.findByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
});
