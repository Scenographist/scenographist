/**
 * #145: frozen-take publication v1 and its local mock receiver, against the
 * synthetic take-publication-v1-synthetic fixture (a rotated, scaled chair,
 * two materials, a generated proxy and a live scene changed after freeze).
 * No editor, connector, token or network is involved.
 */
import { describe, expect, it } from "vitest";
import fixture from "../../tests/fixtures/publication/frozen-take.json";
import "../../shared/registrations";
import { sceneSchema, type Scene } from "../../shared/scene";
import connectFixture from "../../docs/contracts/connect.v1.fixture.json";
import { exchangeReceiptSchema } from "../../shared/connect-contract";
import { SERVER_INFO } from "../services/mcp/server";
import { MCP_TOOL_NAMES } from "../services/mcp/tools";
import {
  PUBLISHER_ENDPOINT,
  TAKE_PUBLICATION,
  canonicalJson,
  publicationExchangeReceipt,
  receivePublication,
  sealPublication,
  sha256Hex,
  type Delivery,
  type PublicationManifest,
  type ReceiverConfig,
  type ReceiverLedger,
} from "../../shared/export/take-publication";
import { PublicationError, publishFrozenTake } from "../services/export/take-publication";
import { readGlbJson } from "../services/export/glb";
import { rotationMatrix } from "../services/export/geometry";

const GOLDEN_MANIFEST_DIGEST = "6478083031a43eade6d9b6dbaa1af29461b4cf113d007940e9b83997b2e94d86";
const GOLDEN_HANDOFF_Z_UP_DIGEST = "af8a31a403a2e02255f46ea1ea5ae12cb1b6766e9c7403540d24a84d1d5a4d2f";
const snapshot = sceneSchema.parse(fixture.snapshot);
const take = fixture.take;
const receiver: ReceiverConfig = { endpoint: "editor-local-mock", projectId: snapshot.projectId, frame: "z-up-right" };

function liveScene(): Scene {
  const live = structuredClone(snapshot);
  live.revision = fixture.liveAfterFreeze.revision;
  const patches = fixture.liveAfterFreeze.objectPatches as Record<string, Partial<Scene["objects"][number]>>;
  live.objects = live.objects.map((o) => ({ ...o, ...(patches[o.id] ?? {}) }));
  live.objects.push({ ...live.objects[1], id: fixture.liveAfterFreeze.addedObjectId, name: "Riser" });
  return live;
}

async function delivered(): Promise<Delivery> {
  const { publication, files } = await publishFrozenTake(take, snapshot);
  return { ...publication, files: { ...files } };
}

async function resealed(edit: (m: PublicationManifest) => void, files?: Record<string, Uint8Array>): Promise<Delivery> {
  const base = await delivered();
  const manifest = structuredClone(base.manifest) as PublicationManifest;
  edit(manifest);
  return { ...(await sealPublication(manifest)), files: files ?? base.files };
}

describe("publisher: manifest from the frozen take", () => {
  it("uses a fixture that is a valid scene document, before and after the live edits", () => {
    expect(sceneSchema.safeParse(snapshot).success).toBe(true);
    expect(sceneSchema.safeParse(liveScene()).success).toBe(true);
  });

  it("carries the source take and revision, frame, units, transforms and material ids", async () => {
    const { publication } = await publishFrozenTake(take, snapshot);
    const m = publication.manifest;
    expect(m.contract).toBe(TAKE_PUBLICATION);
    expect(m.source).toEqual({
      system: "scenographist-take",
      projectId: "prj_synthetic_venue",
      sceneId: "scn_synthetic_stage",
      takeId: "take_synthetic_rotated_scaled",
      takeNumber: 3,
      takeName: take.name,
      sceneRevision: 9,
      frozenAt: take.createdAt,
    });
    expect(m.publisher).toEqual({ service: "scenographist", endpoint: PUBLISHER_ENDPOINT });
    expect(m.frame).toMatchObject({ units: "metres", upAxis: "Y", handedness: "right", rotation: { units: "degrees", order: "XYZ" } });
    // The hidden work light is not drawn, so it is not published.
    expect(m.objects.map((o) => o.id)).toEqual(["obj_chair", "obj_plinth", "obj_statue"]);
    expect(m.objects[0]).toMatchObject({
      fidelity: "exact",
      position_m: { x: 1.5, y: 0.45, z: -2 },
      rotation_deg: { x: 0, y: 30, z: 10 },
      size_m: { width: 0.9, height: 0.9, depth: 1.2 },
      materialId: "mat_oak",
    });
    expect(m.objects[2]).toMatchObject({ fidelity: "visual_only", assetRef: "assets/synthetic/statue.glb", materialId: "mat_steel" });
    expect(m.materials.map((x) => [x.id, x.name])).toEqual([["mat_oak", "Oak veneer"], ["mat_steel", "Brushed steel"]]);
    // No URL, host or secret anywhere in the manifest.
    expect(canonicalJson(m)).not.toMatch(/https?:|token|secret|bearer/i);
  });

  it("hashes the existing writers' bytes, and the layout GLB agrees with the manifest", async () => {
    const { publication, files } = await publishFrozenTake(take, snapshot);
    expect(publication.manifest.files.map((f) => [f.path, f.writer, f.fidelity])).toEqual([
      ["engine/scene.glb", "glb-engine", "visual_only"],
      ["materials.json", "scene-materials", "visual_only"],
    ]);
    for (const f of publication.manifest.files) {
      expect(f.bytes).toBe(files[f.path].byteLength);
      expect(f.sha256).toBe(await sha256Hex(files[f.path]));
    }
    const gltf = readGlbJson(files["engine/scene.glb"]);
    for (const o of publication.manifest.objects) {
      const node = gltf.nodes[o.layoutNode];
      expect(node.extras.id).toBe(o.id);
      expect(node.extras.materialId).toBe(o.materialId);
      expect(node.translation).toEqual([o.position_m.x, o.position_m.y, o.position_m.z]);
      expect(node.scale).toEqual([o.size_m.width, o.size_m.height, o.size_m.depth]);
    }
    const ids = gltf.materials.map((x: { extras?: { materialId?: string } }) => x.extras?.materialId).filter(Boolean);
    expect(ids.sort()).toEqual(["mat_oak", "mat_steel"]);
    const materials = JSON.parse(new TextDecoder().decode(files["materials.json"]));
    expect(materials.revision).toBe(9);
  });

  it("is stable for the same take and ignores the live scene that moved on", async () => {
    const a = await publishFrozenTake(take, snapshot);
    const b = await publishFrozenTake(take, structuredClone(snapshot));
    expect(b.publication.digest).toBe(a.publication.digest);
    expect(a.publication.publicationId).toBe(`pub_${a.publication.digest.slice(0, 24)}`);
    // Golden, in the Workers runtime that publishes. A change to the layout GLB or materials.json
    // writers changes it, and should: it is a different publication. Node's Math.pow differs by one
    // ulp in one GLB colour, so scripts/receiving/publication-fixture.ts prints another digest; a
    // receiver only hashes the bytes it was delivered, so that never breaks a delivery.
    expect(a.publication.digest).toBe(GOLDEN_MANIFEST_DIGEST);
    // The live scene is a different revision: publishing it as this take is refused.
    await expect(publishFrozenTake(take, liveScene())).rejects.toBeInstanceOf(PublicationError);
    // Freezing the live scene as a new take gives a different publication.
    const next = await publishFrozenTake({ ...take, id: "take_synthetic_next", number: 4, sceneRevision: 12 }, liveScene());
    expect(next.publication.digest).not.toBe(a.publication.digest);
    expect(next.publication.manifest.objects.find((o) => o.id === "obj_chair")?.position_m.x).toBe(3.5);
    expect(a.publication.manifest.objects.find((o) => o.id === "obj_chair")?.position_m.x).toBe(1.5);
  });

  it("maps onto the Connect v1 receipt with no target until an editor is verified", async () => {
    const { publication } = await publishFrozenTake(take, snapshot);
    const receipt = exchangeReceiptSchema.parse(
      publicationExchangeReceipt(publication, { exchangeId: "exc_pub_1", connectionId: "conn_take_1", ownerId: fixture.ownerId, at: "2026-12-09T12:00:00.000Z" }),
    );
    expect(receipt).toMatchObject({ connector: "frozen-takes", direction: "out", target: null, revision: null });
    expect(receipt.source).toMatchObject({ system: "scenographist-take", versionId: take.id });
  });
});

describe("against the Connect v1 (#141) and MCP (#142) contracts on main", () => {
  it("matches the authorised frozen-take receipt fixture except the unverified target", async () => {
    const { publication } = await publishFrozenTake(take, snapshot);
    const expected = exchangeReceiptSchema.parse(connectFixture.frozenTake.receipt);
    const ours = exchangeReceiptSchema.parse(
      publicationExchangeReceipt(publication, { exchangeId: expected.exchangeId, connectionId: expected.connectionId, ownerId: expected.ownerId, at: expected.at }),
    );
    const { target, source, ...rest } = expected;
    expect(ours).toMatchObject(rest);
    expect(ours.source).toMatchObject({ system: source.system, versionId: source.versionId, label: source.label });
    // The fixture shows the shape after a verified editor run. Nothing here may set it.
    expect(target).not.toBeNull();
    expect(ours.target).toBeNull();
  });

  it("is not a tool on the Scenographist MCP endpoint, which stays a separate server", () => {
    expect(SERVER_INFO.name).toBe("scenographist");
    expect(SERVER_INFO.name).not.toBe(PUBLISHER_ENDPOINT);
    // Tools may read a publication and confirm an import (#1127); none publishes.
    expect(MCP_TOOL_NAMES.filter((n) => /publi/i.test(n))).toEqual(["list_publications", "get_publication", "acknowledge_publication"]);
  });
});

describe("mock receiver: checks and a deterministic hand-off", () => {
  it("proposes a hand-off whose z-up transforms are the same rotation and scale", async () => {
    const result = await receivePublication(await delivered(), receiver, new Map());
    expect(result.status).toBe("proposed");
    if (result.status === "refused") return;
    const { handoff } = result;
    expect(handoff.liveSceneRead).toBe(false);
    expect(handoff.source.sceneRevision).toBe(9);
    expect(handoff.steps.map((s) => [s.objectId, s.action, s.materialId])).toEqual([
      ["obj_chair", "place", "mat_oak"],
      ["obj_plinth", "place", "mat_steel"],
      ["obj_statue", "place_proxy", "mat_steel"],
    ]);
    const chair = handoff.steps[0];
    expect(chair.location).toEqual({ x: 1.5, y: 2, z: 0.45 });
    expect(chair.scale).toEqual({ x: 0.9, y: 1.2, z: 0.9 });
    // Independent check with the export writers' own rotation: C · R · Cᵀ.
    const C = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
    const R = rotationMatrix({ x: 0, y: 30, z: 10 });
    const Rz = rotationMatrix(chair.rotationXyzDeg);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        let v = 0;
        for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) v += C[i][k] * R[k][l] * C[j][l];
        expect(Rz[i][j]).toBeCloseTo(v, 9);
      }
  });

  it("keeps the y-up hand-off identical to the manifest", async () => {
    const result = await receivePublication(await delivered(), { ...receiver, frame: "y-up-right" }, new Map());
    if (result.status === "refused") throw new Error(result.error);
    expect(result.handoff.steps[0]).toMatchObject({
      location: { x: 1.5, y: 0.45, z: -2 },
      rotationXyzDeg: { x: 0, y: 30, z: 10 },
      scale: { x: 0.9, y: 0.9, z: 1.2 },
    });
  });

  it("blocks proxies from being placed as exact geometry", async () => {
    const result = await receivePublication(await delivered(), receiver, new Map());
    if (result.status === "refused") throw new Error(result.error);
    expect(result.handoff.blocked).toEqual([{ objectId: "obj_statue", reason: expect.stringContaining("visual_only") }]);
    // A re-sealed manifest that relabels the proxy as exact is refused, not trusted.
    const relabelled = await resealed((m) => {
      m.objects[2].fidelity = "exact";
    });
    expect(await receivePublication(relabelled, receiver, new Map())).toMatchObject({ status: "refused", error: "proxy_inconsistent" });
    const exactLayout = await resealed((m) => {
      m.files[0].fidelity = "exact";
    });
    expect(await receivePublication(exactLayout, receiver, new Map())).toMatchObject({ status: "refused", error: "proxy_inconsistent" });
  });

  it("returns the same hand-off as unchanged on repeat delivery", async () => {
    const ledger: ReceiverLedger = new Map();
    const first = await receivePublication(await delivered(), receiver, ledger);
    const again = await receivePublication(await delivered(), receiver, ledger);
    expect(first.status).toBe("proposed");
    expect(again.status).toBe("unchanged");
    if (first.status === "refused" || again.status === "refused") return;
    expect(again.handoffDigest).toBe(first.handoffDigest);
    expect(first.handoffDigest).toBe(GOLDEN_HANDOFF_Z_UP_DIGEST);
    expect(canonicalJson(again.handoff)).toBe(canonicalJson(first.handoff));
    expect(ledger.size).toBe(2); // the publication, and the first publication of this take and revision
    // The same take received for another frame is a new proposal, not a repeat.
    const other = await receivePublication(await delivered(), { ...receiver, frame: "y-up-right" }, ledger);
    expect(other.status).toBe("proposed");
  });

  it("refuses a publication outside the receiver's project scope", async () => {
    const ledger: ReceiverLedger = new Map();
    const result = await receivePublication(await delivered(), { ...receiver, projectId: fixture.otherProjectId }, ledger);
    expect(result).toEqual({ status: "refused", error: "not_owner", details: [] });
    expect(ledger.size).toBe(0);
  });

  it("keeps the publisher and receiver endpoints distinct", async () => {
    for (const endpoint of [PUBLISHER_ENDPOINT, "editor-local-mock"]) {
      const d = await delivered();
      if (endpoint !== PUBLISHER_ENDPOINT) (d.manifest as { publisher: { endpoint: string } }).publisher.endpoint = endpoint;
      const result = await receivePublication(d, { ...receiver, endpoint }, new Map());
      expect(result).toMatchObject({ status: "refused", error: "endpoint_conflict" });
    }
  });

  it("refuses missing or malformed manifest data and names it", async () => {
    const noUnits = await delivered();
    delete (noUnits.manifest as { frame: { units?: string } }).frame.units;
    expect(await receivePublication(noUnits, receiver, new Map())).toMatchObject({
      status: "refused",
      error: "missing_manifest_data",
      details: [expect.stringContaining("frame.units")],
    });
    const noRevision = await delivered();
    delete (noRevision.manifest as { source: { sceneRevision?: number } }).source.sceneRevision;
    expect(await receivePublication(noRevision, receiver, new Map())).toMatchObject({
      error: "missing_manifest_data",
      details: [expect.stringContaining("source.sceneRevision")],
    });
    const noHash = await delivered();
    delete (noHash.manifest as { files: { sha256?: string }[] }).files[0].sha256;
    expect(await receivePublication(noHash, receiver, new Map())).toMatchObject({ error: "missing_manifest_data" });
    const danglingMaterial = await resealed((m) => {
      m.materials = m.materials.filter((x) => x.id !== "mat_oak");
    });
    expect(await receivePublication(danglingMaterial, receiver, new Map())).toMatchObject({
      error: "missing_manifest_data",
      details: ["objects.obj_chair.materialId: mat_oak is not in materials"],
    });
    expect(await receivePublication({ ...(await delivered()), manifest: { contract: "scenographist.take-publication/v2" } }, receiver, new Map())).toMatchObject({
      error: "unsupported_contract",
    });
  });

  it("refuses a manifest that does not match its digest, and bad or missing files", async () => {
    const edited = await delivered();
    (edited.manifest as PublicationManifest).objects[0].rotation_deg.y = 31;
    expect(await receivePublication(edited, receiver, new Map())).toMatchObject({ error: "digest_mismatch" });

    const tampered = await delivered();
    const glb = new Uint8Array(tampered.files["engine/scene.glb"]);
    glb[glb.length - 1] ^= 0xff;
    tampered.files["engine/scene.glb"] = glb;
    expect(await receivePublication(tampered, receiver, new Map())).toMatchObject({ error: "file_hash_mismatch", details: ["engine/scene.glb"] });

    const missing = await delivered();
    delete missing.files["materials.json"];
    expect(await receivePublication(missing, receiver, new Map())).toMatchObject({ error: "missing_file", details: ["materials.json"] });

    const extra = await delivered();
    extra.files["notes.txt"] = new TextEncoder().encode("not listed");
    expect(await receivePublication(extra, receiver, new Map())).toMatchObject({ error: "unexpected_file", details: ["notes.txt"] });
  });
});
