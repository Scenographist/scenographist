/**
 * Frozen-take publication, v1 (#145): the smallest one-way, versioned
 * hand-off of a take to a receiving editor. Pure and editor neutral.
 *
 * Scenographist side: a publication manifest built from a take's frozen
 * snapshot (never the live scene) and from files the existing export writers
 * produced. It carries the source take and scene revision, the coordinate
 * frame and units, per-object transforms, material identifiers and the
 * SHA-256 of every delivered file. Its digest is the SHA-256 of the canonical
 * JSON of the manifest, and the publication id is derived from that digest,
 * so the same frozen take always publishes the same id.
 *
 * Receiving side: receivePublication is a local mock of what any editor
 * adapter (add-on, file drop or editor MCP) must check before it touches its
 * own scene, and the deterministic hand-off it proposes. Nothing here opens a
 * connection, reads a token or calls an editor.
 *
 * Two endpoints stay distinct: the manifest names the publisher endpoint
 * ("scenographist-export"); a receiver names its own, and refuses a delivery
 * that claims to come from itself. No manifest field holds a URL or a secret.
 *
 * Changing a field's meaning needs v2; adding an optional field does not.
 */
import { z } from "zod";
import { CONNECT_CONTRACT, type ExchangeReceipt } from "../connect-contract";

export const TAKE_PUBLICATION = "scenographist.take-publication/v1" as const;
export const PUBLISHER_ENDPOINT = "scenographist-export" as const;

/** The frame every v1 manifest is written in: the scene's own. */
export const SOURCE_FRAME = {
  units: "metres",
  upAxis: "Y",
  handedness: "right",
  /** R = Rz · Ry · Rx: rotate about X, then Y, then Z (fixed axes). */
  rotation: { units: "degrees", order: "XYZ" },
  /** Full extents: width along X, height along Y, depth along Z. */
  size: "extents",
} as const;

const vec = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().min(1).max(200);

export const publishedObjectSchema = z
  .object({
    id,
    name: z.string().min(1).max(200),
    kind: z.string().min(1).max(100),
    /** exact: authored geometry. visual_only: a proxy box standing in for a generated or captured mesh. */
    fidelity: z.enum(["exact", "visual_only"]),
    position_m: vec,
    rotation_deg: vec,
    size_m: z.object({ width: z.number().positive(), height: z.number().positive(), depth: z.number().positive() }).strict(),
    /** Palette id from the take's parts-materials, or null when unassigned. */
    materialId: id.nullable(),
    /** Node index in engine/scene.glb; the node's extras.id equals id. */
    layoutNode: z.number().int().nonnegative(),
    /** Stored asset key of a generated mesh. Not delivered in v1: the object stays a proxy. */
    assetRef: z.string().max(1024).nullable(),
    /** Kind and settings of a piece of equipment (#1156); absent for everything else. */
    equipment: z.object({ schema: z.literal("scenographist.equipment/v1"), kind: z.string().min(1).max(100), params: z.record(z.string(), z.unknown()) }).strict().optional(),
  })
  .strict();

export const publishedMaterialSchema = z
  .object({
    id,
    name: z.string().min(1).max(2000),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    roughness: z.number().min(0).max(1),
    metalness: z.number().min(0).max(1),
  })
  .strict();

export const publishedFileSchema = z
  .object({
    path: z.string().min(1).max(300),
    writer: z.string().min(1).max(60),
    fidelity: z.enum(["exact", "visual_only"]),
    bytes: z.number().int().nonnegative(),
    sha256,
  })
  .strict();

export const publicationManifestSchema = z
  .object({
    contract: z.literal(TAKE_PUBLICATION),
    source: z
      .object({
        system: z.literal("scenographist-take"),
        projectId: id,
        sceneId: id,
        takeId: id,
        takeNumber: z.number().int().positive(),
        takeName: z.string().min(1).max(200),
        /** The scene revision frozen into the take; later live edits are never read. */
        sceneRevision: z.number().int().nonnegative(),
        frozenAt: z.string().datetime({ offset: true }),
      })
      .strict(),
    publisher: z.object({ service: z.literal("scenographist"), endpoint: z.literal(PUBLISHER_ENDPOINT) }).strict(),
    frame: z
      .object({
        units: z.literal("metres"),
        upAxis: z.literal("Y"),
        handedness: z.literal("right"),
        rotation: z.object({ units: z.literal("degrees"), order: z.literal("XYZ") }).strict(),
        size: z.literal("extents"),
      })
      .strict(),
    objects: z.array(publishedObjectSchema).min(1).max(500),
    materials: z.array(publishedMaterialSchema).max(500),
    files: z.array(publishedFileSchema).min(1).max(100),
  })
  .strict();
export type PublicationManifest = z.infer<typeof publicationManifestSchema>;
export type PublishedObject = z.infer<typeof publishedObjectSchema>;

/** What Scenographist records and hands over: the manifest, its digest and the id derived from it. */
export interface Publication {
  publicationId: string;
  digest: string;
  manifest: PublicationManifest;
}

/** One delivery to a receiver: the publication plus the bytes of each listed file. */
export interface Delivery {
  publicationId: unknown;
  digest: unknown;
  manifest: unknown;
  files: Record<string, Uint8Array>;
}

// ---------------------------------------------------------------- encoding

/** JSON with object keys sorted at every level and -0 written as 0. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && Object.is(value, -0)) return "0";
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sealPublication(manifest: PublicationManifest): Promise<Publication> {
  const parsed = publicationManifestSchema.parse(manifest);
  const digest = await sha256Hex(canonicalJson(parsed));
  return { publicationId: `pub_${digest.slice(0, 24)}`, digest, manifest: parsed };
}

/** The Connect directory's view of a publication (#141): out, versioned, target unset until verified. */
export function publicationExchangeReceipt(
  publication: Publication,
  row: { exchangeId: string; connectionId: string; ownerId: string; at: string },
): ExchangeReceipt {
  const s = publication.manifest.source;
  return {
    contract: CONNECT_CONTRACT,
    exchangeId: row.exchangeId,
    connectionId: row.connectionId,
    connector: "frozen-takes",
    direction: "out",
    source: { system: "scenographist-take", versionId: s.takeId, label: s.takeName, createdAt: s.frozenAt },
    scope: { projectId: s.projectId, sceneId: s.sceneId },
    ownerId: row.ownerId,
    status: "applied",
    error: null,
    revision: null,
    // A named application and version is set only from real editor evidence, never by this contract.
    target: null,
    at: row.at,
  };
}

// ---------------------------------------------------------------- frames

type Mat3 = [[number, number, number], [number, number, number], [number, number, number]];
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

function eulerXyz(r: { x: number; y: number; z: number }): Mat3 {
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(rad(r.x)), Math.sin(rad(r.x)), Math.cos(rad(r.y)), Math.sin(rad(r.y)), Math.cos(rad(r.z)), Math.sin(rad(r.z))];
  // Rz · Ry · Rx, written out.
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
}
function toEulerXyz(m: Mat3): { x: number; y: number; z: number } {
  const sy = Math.max(-1, Math.min(1, -m[2][0]));
  const y = Math.asin(sy);
  if (Math.abs(sy) < 1 - 1e-12) return { x: deg(Math.atan2(m[2][1], m[2][2])), y: deg(y), z: deg(Math.atan2(m[1][0], m[0][0])) };
  // Gimbal lock: put the whole turn on X.
  return { x: deg(Math.atan2(-m[1][2], m[1][1])), y: deg(y), z: 0 };
}
/** Y-up right-handed to Z-up right-handed: (x, y, z) -> (x, -z, y). */
const Y_TO_Z: Mat3 = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
const mul = (a: Mat3, b: Mat3) =>
  [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j])) as Mat3;
const transpose = (a: Mat3) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[j][i])) as Mat3;

/** Rounded to 1e-9 so the hand-off digest does not move with float noise. */
const fixed = (n: number) => {
  const v = Math.round(n * 1e9) / 1e9;
  return Object.is(v, -0) ? 0 : v;
};
const fixedVec = (v: { x: number; y: number; z: number }) => ({ x: fixed(v.x), y: fixed(v.y), z: fixed(v.z) });

/**
 * Receiving frames a v1 receiver may ask for. Both are generic; neither names
 * an editor. "z-up-right" is the #174 Blender mapping, (x, -z, y), and is
 * also what other Z-up tools use.
 */
export const RECEIVER_FRAMES = ["y-up-right", "z-up-right"] as const;
export type ReceiverFrame = (typeof RECEIVER_FRAMES)[number];

export function transformFor(o: PublishedObject, frame: ReceiverFrame) {
  if (frame === "y-up-right")
    return {
      location: fixedVec(o.position_m),
      rotationXyzDeg: fixedVec(o.rotation_deg),
      scale: fixedVec({ x: o.size_m.width, y: o.size_m.height, z: o.size_m.depth }),
    };
  const p = o.position_m;
  const r = mul(mul(Y_TO_Z, eulerXyz(o.rotation_deg)), transpose(Y_TO_Z));
  return {
    location: fixedVec({ x: p.x, y: -p.z, z: p.y }),
    rotationXyzDeg: fixedVec(toEulerXyz(r)),
    // Local axes map the same way: width stays X, depth becomes Y, height becomes Z.
    scale: fixedVec({ x: o.size_m.width, y: o.size_m.depth, z: o.size_m.height }),
  };
}

// ---------------------------------------------------------------- receiver

export const receiverRefusals = [
  "unsupported_contract", // the delivery names a contract this receiver does not read
  "missing_manifest_data", // required manifest fields are absent or malformed; details name them
  "digest_mismatch", // the manifest does not hash to the digest or publication id it came with
  "missing_file", // a listed file was not delivered
  "unexpected_file", // a delivered file is not listed
  "file_hash_mismatch", // a delivered file does not hash to its listed SHA-256 or size
  "proxy_inconsistent", // a proxy is labelled exact, or a file claims exact over a proxy
  "not_owner", // the publication's project is outside this receiver's project scope (#141 code)
  "endpoint_conflict", // the delivery claims to come from the receiver's own endpoint
] as const;
export type ReceiverRefusal = (typeof receiverRefusals)[number];

export interface ReceiverConfig {
  /** The receiver's own endpoint id, e.g. an editor add-on or editor MCP server. Never the publisher's. */
  endpoint: string;
  /** The one project this receiver may write publications for. */
  projectId: string;
  frame: ReceiverFrame;
}

export interface HandoffStep {
  order: number;
  objectId: string;
  name: string;
  /** place: authored geometry. place_proxy: a labelled box; the receiver must not treat it as exact. */
  action: "place" | "place_proxy";
  location: { x: number; y: number; z: number };
  rotationXyzDeg: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
  materialId: string | null;
  layoutNode: number;
}

export interface Handoff {
  contract: typeof TAKE_PUBLICATION;
  publicationId: string;
  manifestDigest: string;
  source: PublicationManifest["source"];
  frame: ReceiverFrame;
  /** Always false: the hand-off is built from the frozen manifest alone. */
  liveSceneRead: false;
  materials: PublicationManifest["materials"];
  steps: HandoffStep[];
  /** Objects the receiver may place only as labelled proxies, and why. */
  blocked: { objectId: string; reason: string }[];
}

export type ReceiveResult =
  | {
      status: "proposed" | "unchanged";
      publicationId: string;
      handoff: Handoff;
      handoffDigest: string;
      /**
       * Set when this receiver already accepted a different publication of the same take and
       * revision: the bytes differ (a re-render, perhaps in another runtime, or a changed writer).
       * The operator decides; a retry should resend the stored publication instead.
       */
      sameTakeAs?: string;
    }
  | { status: "refused"; error: ReceiverRefusal; details: string[] };

/**
 * Receipts a receiver keeps: project and publication id -> hand-off digest, and
 * project, take and revision -> the first publication id accepted for it.
 */
export type ReceiverLedger = Map<string, string>;

const refuse = (error: ReceiverRefusal, details: string[] = []): ReceiveResult => ({ status: "refused", error, details });

const PROXY_REASON = "visual_only: a proxy box for a generated or captured mesh, not exact geometry";

/**
 * The mock receiver: checks a delivery in a fixed order and, when it passes,
 * proposes a deterministic hand-off. A repeat of an accepted publication
 * returns the same hand-off as "unchanged". Nothing is applied here.
 */
export async function receivePublication(
  delivery: Delivery,
  config: ReceiverConfig,
  ledger: ReceiverLedger,
): Promise<ReceiveResult> {
  const raw = delivery.manifest as { contract?: unknown; publisher?: { endpoint?: unknown } } | null;
  if (!raw || typeof raw !== "object" || raw.contract !== TAKE_PUBLICATION)
    return refuse("unsupported_contract", [`expected ${TAKE_PUBLICATION}`]);
  if (raw.publisher?.endpoint === config.endpoint || config.endpoint === PUBLISHER_ENDPOINT)
    return refuse("endpoint_conflict", ["the publisher and receiver endpoints must differ"]);
  const parsed = publicationManifestSchema.safeParse(delivery.manifest);
  if (!parsed.success)
    return refuse(
      "missing_manifest_data",
      parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  const manifest = parsed.data;
  const gaps = referenceGaps(manifest);
  if (gaps.length) return refuse("missing_manifest_data", gaps);

  const digest = await sha256Hex(canonicalJson(manifest));
  if (digest !== delivery.digest || delivery.publicationId !== `pub_${digest.slice(0, 24)}`)
    return refuse("digest_mismatch", [`manifest hashes to ${digest}`]);

  if (manifest.source.projectId !== config.projectId) return refuse("not_owner");

  const listed = new Set(manifest.files.map((f) => f.path));
  const missing = manifest.files.filter((f) => !(f.path in delivery.files)).map((f) => f.path);
  if (missing.length) return refuse("missing_file", missing);
  const extra = Object.keys(delivery.files).filter((p) => !listed.has(p)).sort();
  if (extra.length) return refuse("unexpected_file", extra);
  const bad: string[] = [];
  for (const f of manifest.files) {
    const bytes = delivery.files[f.path];
    if (bytes.byteLength !== f.bytes || (await sha256Hex(bytes)) !== f.sha256) bad.push(f.path);
  }
  if (bad.length) return refuse("file_hash_mismatch", bad);

  const proxyGaps = proxyInconsistencies(manifest);
  if (proxyGaps.length) return refuse("proxy_inconsistent", proxyGaps);

  const publicationId = delivery.publicationId as string;
  const handoff = buildHandoff(publicationId, digest, manifest, config.frame);
  const handoffDigest = await sha256Hex(canonicalJson(handoff));
  const key = `${config.projectId}\u0000${publicationId}`;
  const takeKey = `${config.projectId}\u0000take\u0000${manifest.source.takeId}\u0000${manifest.source.sceneRevision}`;
  const first = ledger.get(takeKey);
  const sameTakeAs = first && first !== publicationId ? { sameTakeAs: first } : {};
  const seen = ledger.get(key);
  if (seen === handoffDigest) return { status: "unchanged", publicationId, handoff, handoffDigest, ...sameTakeAs };
  ledger.set(key, handoffDigest);
  if (!first) ledger.set(takeKey, publicationId);
  return { status: "proposed", publicationId, handoff, handoffDigest, ...sameTakeAs };
}

function referenceGaps(m: PublicationManifest): string[] {
  const out: string[] = [];
  const materials = new Set(m.materials.map((x) => x.id));
  if (materials.size !== m.materials.length) out.push("materials: duplicate material id");
  const ids = new Set<string>();
  for (const o of m.objects) {
    if (ids.has(o.id)) out.push(`objects.${o.id}: duplicate object id`);
    ids.add(o.id);
    if (o.materialId !== null && !materials.has(o.materialId)) out.push(`objects.${o.id}.materialId: ${o.materialId} is not in materials`);
  }
  const paths = new Set<string>();
  for (const f of m.files) {
    if (paths.has(f.path)) out.push(`files.${f.path}: listed twice`);
    paths.add(f.path);
  }
  if (!paths.has("engine/scene.glb")) out.push("files: engine/scene.glb (the layout the objects' layoutNode points into) is not listed");
  return out;
}

function proxyInconsistencies(m: PublicationManifest): string[] {
  const out: string[] = [];
  for (const o of m.objects)
    if (o.assetRef !== null && o.fidelity === "exact")
      out.push(`objects.${o.id}: a generated asset is delivered as a box, so it must be visual_only`);
  const anyProxy = m.objects.some((o) => o.fidelity === "visual_only");
  const layout = m.files.find((f) => f.path === "engine/scene.glb");
  if (anyProxy && layout?.fidelity === "exact")
    out.push("files.engine/scene.glb: contains visual_only proxies, so it cannot be exact");
  return out;
}

function buildHandoff(publicationId: string, digest: string, m: PublicationManifest, frame: ReceiverFrame): Handoff {
  const objects = [...m.objects].sort((a, b) => a.layoutNode - b.layoutNode || (a.id < b.id ? -1 : 1));
  return {
    contract: TAKE_PUBLICATION,
    publicationId,
    manifestDigest: digest,
    source: m.source,
    frame,
    liveSceneRead: false,
    materials: [...m.materials].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    steps: objects.map((o, i) => ({
      order: i + 1,
      objectId: o.id,
      name: o.name,
      action: o.fidelity === "exact" ? "place" : "place_proxy",
      ...transformFor(o, frame),
      materialId: o.materialId,
      layoutNode: o.layoutNode,
    })),
    blocked: objects.filter((o) => o.fidelity !== "exact").map((o) => ({ objectId: o.id, reason: PROXY_REASON })),
  };
}
