/**
 * SAM 3D Objects on a self-hosted GPU worker (#31), for image to layout (#22).
 *
 * The host runs gpu/sam3d (a RunPod Serverless handler). The Worker talks to
 * it with RunPod's queue API: POST {endpoint}/run, GET {endpoint}/status/:id,
 * POST {endpoint}/cancel/:id, all with "Authorization: Bearer SAM3D_API_KEY".
 * The host reads the image and uploads one GLB per object through the signed
 * URLs in input.host, then returns poses. This file turns those poses into the
 * product's layout result (shared/image-layout.ts); nothing here is trusted
 * until it has passed that schema.
 */
import { z } from "zod";
import {
  layoutResultSchema,
  type LayoutResult,
} from "../../shared/image-layout";
import type { ProviderAdapter } from "./adapters";
import { ApiError } from "../lib/errors";
import { userRoot } from "../lib/storage-keys";

/** Contract version the handler in gpu/sam3d returns. */
export const HOST_CONTRACT = 2;
/** Most objects one image may produce; the host is asked for no more. */
export const MAX_LAYOUT_OBJECTS = 12;
/** Reject before a paid host submission; matches the v2 CPU image decoder. */
export const MAX_LAYOUT_IMAGE_BYTES = 20 * 1024 * 1024;

const num = z.number().finite();
const glbName = z.string().regex(/^[A-Za-z0-9_-]{1,60}\.glb$/);
const plyName = z.string().regex(/^[A-Za-z0-9_-]{1,60}\.ply$/);
export const hostOutputSchema = z
  .object({
    version: z.literal(HOST_CONTRACT),
    /** Camera convention of the poses: x right, y down, z forward. */
    frame: z.literal("opencv"),
    objects: z
      .array(
        z
          .object({
            id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
            label: z.string().min(1).max(200).optional(),
            confidence: z.number().min(0).max(1).optional(),
            glb: glbName,
            ply: plyName.optional(),
            /** Object to camera rotation, quaternion w, x, y, z. */
            rotation_wxyz: z
              .tuple([num, num, num, num])
              .refine((q) => Number.isFinite(Math.hypot(...q)) && Math.hypot(...q) > 1e-12, "Zero quaternion"),
            /** Centre of the object's box in camera space, estimated units. */
            translation: z.tuple([num, num, num]),
            /** Box size in the object's own frame after scale, estimated units. */
            extent: z.tuple([num.positive(), num.positive(), num.positive()]),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_LAYOUT_OBJECTS),
  })
  .strict()
  .superRefine((output, ctx) => {
    const ids = new Set<string>(),
      names = new Set<string>();
    for (const object of output.objects) {
      if (ids.has(object.id))
        ctx.addIssue({ code: "custom", message: "Duplicate host object id" });
      ids.add(object.id);
      for (const name of [object.glb, object.ply])
        if (name) {
          if (names.has(name))
            ctx.addIssue({
              code: "custom",
              message: "Duplicate host output file",
            });
          names.add(name);
        }
    }
  });
export type HostOutput = z.infer<typeof hostOutputSchema>;

type M3 = number[][];
function quatMatrix([w, x, y, z]: number[]): M3 {
  const n = Math.hypot(w, x, y, z) || 1;
  [w, x, y, z] = [w / n, x / n, y / n, z / n];
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}
/** Euler degrees in the viewport's "ZYX" order (R = Rz · Ry · Rx). */
function eulerZYX(m: M3) {
  const deg = (r: number) => (r * 180) / Math.PI + 0;
  const y = Math.asin(Math.max(-1, Math.min(1, -m[2][0])));
  if (Math.abs(m[2][0]) < 0.9999999)
    return {
      x: deg(Math.atan2(m[2][1], m[2][2])),
      y: deg(y),
      z: deg(Math.atan2(m[1][0], m[0][0])),
    };
  return { x: 0, y: deg(y), z: deg(Math.atan2(-m[0][1], m[1][1])) };
}

/**
 * Host poses to a layout result. Camera space (x right, y down, z forward) is
 * turned into scene space (y up, the camera looking along -z) by a half turn
 * about x. Then the objects are moved so the lowest one rests on the floor
 * and their footprint is centred on the origin. Units stay estimated units (scale 1); metric calibration belongs to the user.
 */
export function hostToLayout(
  output: HostOutput,
  uploadPrefix: string,
): LayoutResult {
  const flip = (v: number[]) => [v[0], -v[1], -v[2]];
  const placed = output.objects.map((o) => {
    const [w, x, y, z] = o.rotation_wxyz;
    // Only the camera basis changes; the GLB local axes do not.
    // Rscene = diag(1,-1,-1) * Rcv, not F * Rcv * F.
    const m = quatMatrix([w, x, y, z]).map((row, axis) =>
      row.map((v) => (axis === 0 ? v : -v)),
    );
    const c = flip(o.translation);
    // Half extents of the rotated box along each scene axis.
    const half = [0, 1, 2].map((r) =>
      [0, 1, 2].reduce((s, k) => s + (Math.abs(m[r][k]) * o.extent[k]) / 2, 0),
    );
    return { o, m, c, half };
  });
  const floor = Math.min(...placed.map((p) => p.c[1] - p.half[1]));
  const minX = Math.min(...placed.map((p) => p.c[0] - p.half[0])),
    maxX = Math.max(...placed.map((p) => p.c[0] + p.half[0]));
  const minZ = Math.min(...placed.map((p) => p.c[2] - p.half[2])),
    maxZ = Math.max(...placed.map((p) => p.c[2] + p.half[2]));
  const r = (v: number) => v + 0;
  const result = {
    scale: 1,
    objects: placed.map(({ o, m, c }) => ({
      id: o.id,
      ...(o.label ? { label: o.label } : {}),
      centre: {
        x: r(c[0] - (minX + maxX) / 2),
        y: r(c[1] - floor),
        z: r(c[2] - (minZ + maxZ) / 2),
      },
      size: {
        width: r(o.extent[0]),
        height: r(o.extent[1]),
        depth: r(o.extent[2]),
      },
      rotation: eulerZYX(m),
      ...(o.confidence !== undefined ? { confidence: o.confidence } : {}),
      assetKey: `${uploadPrefix}${o.glb}`,
      ...(o.ply ? { splatKey: `${uploadPrefix}${o.ply}` } : {}),
    })),
  };
  return layoutResultSchema.parse(result);
}

interface RunpodJob {
  id?: string;
  status?:
    | "IN_QUEUE"
    | "IN_PROGRESS"
    | "COMPLETED"
    | "FAILED"
    | "CANCELLED"
    | "TIMED_OUT";
  output?: unknown;
  error?: unknown;
}

async function hostJson(response: Response): Promise<RunpodJob | null> {
  if (!response.body) return null;
  const reader = response.body.getReader(),
    parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > 128 * 1024) {
        await reader.cancel();
        return null;
      }
      parts.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

async function runpod(
  endpoint: string,
  key: string,
  path: string,
  body?: unknown,
): Promise<RunpodJob> {
  const host = new URL(endpoint);
  if (
    host.protocol !== "https:" ||
    host.hostname !== "api.runpod.ai" ||
    !/^\/v2\/[A-Za-z0-9_-]+\/?$/.test(host.pathname) ||
    host.username ||
    host.password ||
    host.search ||
    host.hash
  )
    throw new ApiError(422, "Expected a RunPod HTTPS serverless endpoint");
  let response: Response;
  try {
    response = await fetch(`${endpoint.replace(/\/+$/, "")}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
    });
  } catch {
    throw new ApiError(
      path === "/run" ? 409 : 503,
      path === "/run"
        ? "Layout submission outcome is unknown; inspect the host before retrying."
        : "The layout host did not respond within the request budget.",
    );
  }
  const payload = await hostJson(response);
  if (!response.ok || !payload) {
    console.error(
      `SAM 3D host ${path.split("/")[1]} failed: ${response.status}`,
    );
    if (path === "/run" && (response.status >= 500 || response.ok))
      throw new ApiError(
        409,
        "Layout submission outcome is unknown; inspect the host before retrying.",
      );
    const busy = response.status === 429 || response.status >= 500;
    throw new ApiError(
      busy ? 503 : 422,
      busy
        ? "The layout host is busy. The job will be retried."
        : "The layout host rejected the request.",
    );
  }
  return payload;
}

/** Folder the host uploads into; also the job's output prefix. */
export const sam3dPrefix = (job: { userId: string; jobId: string }) =>
  `${userRoot(job.userId)}layouts/${job.jobId}/`;

export const sam3dLayout: ProviderAdapter = {
  kind: "image_layout",
  provider: "sam3d",
  secret: "SAM3D_API_KEY",
  endpoint: "SAM3D_ENDPOINT",
  hostAccess: true,
  prefix: sam3dPrefix,
  async start(key, input, config) {
    if (!input.host) throw new Error("SAM 3D needs signed host URLs");
    const job = await runpod(config.endpoint!, key, "/run", {
      input: {
        contract: HOST_CONTRACT,
        image_url: input.host.imageUrl,
        upload_url: input.host.uploadUrl,
        upload_expires_at: input.host.expiresAt,
        max_objects: MAX_LAYOUT_OBJECTS,
        seed: input.seed ?? 0,
        formats: ["glb"],
      },
      policy: { executionTimeout: 1_200_000, ttl: 1_800_000 },
      // input image + output grants live for 2h; queue + execution are bounded.
    });
    if (typeof job.id !== "string" || !job.id || job.id.length > 200)
      throw new ApiError(
        409,
        "Layout submission outcome is unknown; inspect the host before retrying.",
      );
    return { taskId: job.id, stage: "layout", quality: input.quality };
  },
  async poll(key, state, config) {
    const job = await runpod(
      config.endpoint!,
      key,
      `/status/${encodeURIComponent(state.taskId)}`,
    );
    if (job.status === "IN_QUEUE") return { status: "running", progress: 5 };
    if (job.status === "IN_PROGRESS")
      return { status: "running", progress: 50 };
    if (job.status !== "COMPLETED")
      return {
        status: "failed",
        error: `SAM 3D host job ${String(job.status ?? "unknown").toLowerCase()}${typeof job.error === "string" && job.error.includes("CUDA out of memory") ? ": CUDA out of memory" : ""}`,
      };
    const parsed = hostOutputSchema.safeParse(job.output);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return {
        status: "failed",
        error: `SAM 3D host output did not match the contract${issue ? `: ${issue.path.join(".")} ${issue.message}` : ""}`,
      };
    }
    // The prefix is fixed per job; the stored keys are checked again by the
    // GenerationJob object (they must exist and sit under the job's folder).
    const prefix = sam3dPrefix({ userId: state.userId!, jobId: state.jobId! });
    let layout: LayoutResult;
    try {
      layout = hostToLayout(parsed.data, prefix);
    } catch {
      return {
        status: "failed",
        error: "SAM 3D host poses could not be turned into a layout",
      };
    }
    return {
      status: "succeeded",
      progress: 100,
      outputs: [
        {
          url: "",
          body: JSON.stringify(layout),
          format: "json",
          role: "layout",
        },
        ...parsed.data.objects.flatMap((o) => [
          { url: "", storedKey: `${prefix}${o.glb}`, format: "glb" },
          ...(o.ply
            ? [{ url: "", storedKey: `${prefix}${o.ply}`, format: "ply" }]
            : []),
        ]),
      ],
    };
  },
  async cancel(key, state, config) {
    await runpod(
      config.endpoint!,
      key,
      `/cancel/${encodeURIComponent(state.taskId)}`,
      {},
    );
  },
};
