/**
 * #146 local integration, feature off: a fake Picker selection and a fake Drive
 * client (synthetic bytes, no Google call) feed the real project Files storage
 * (#152) and the real brief draft compare-and-set (#134/#218) through the
 * client's own attach helper. Disposable: nothing here is wired to a route.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExchangeReceipt } from "../../shared/connect-contract";
import type { BriefDraft, DraftReference } from "../../shared/brief-draft";
import {
  DRIVE_IMPORT_ENABLED,
  importSelectedFile,
  projectFileSink,
  selectionFromPicker,
  type DriveClient,
  type DriveFileMeta,
} from "../services/drive-import";
import { projectFilePrefix } from "../services/projectFiles";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const png = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);
const pngNamed = (tag: string) => {
  const tail = new TextEncoder().encode(tag);
  const out = new Uint8Array(png.length + tail.length);
  out.set(png);
  out.set(tail, png.length);
  return out;
};
/**
 * The browser's own attach helper (client/src/lib/drive-draft.ts), run against
 * the worker. It is typed for the DOM (fetch credentials/cache), which the
 * Workers types lack, so it is loaded by path and given its signature here.
 */
type Attach = (projectId: string, ref: DraftReference, fetcher: typeof fetch) => Promise<{ kind: string; status?: number }>;
const clientHelper = "../../client/src/lib/drive-draft";
const { attachToDraft } = (await import(/* @vite-ignore */ clientHelper)) as { attachToDraft: Attach };

const T0 = new Date("2026-12-09T12:00:00.000Z");

type Stored = DriveFileMeta & { bytes: Uint8Array };
/** Two files in one synthetic Drive folder; only the first is picked. */
const folder = (): Stored[] => [
  { id: "synthetic-selected-png-0001", name: "Stage sketch.png", mimeType: "image/png", version: "7", modifiedTime: T0.toISOString(), headRevisionId: "rev-a", size: "80", bytes: pngNamed("selected-a") },
  { id: "synthetic-unselected-0002", name: "Budget.png", mimeType: "image/png", version: "3", modifiedTime: T0.toISOString(), headRevisionId: "rev-x", size: "80", bytes: pngNamed("unselected") },
  { id: "synthetic-selected-doc-0003", name: "Run sheet", mimeType: "application/vnd.google-apps.document", version: "12", modifiedTime: T0.toISOString(), bytes: new TextEncoder().encode("%PDF-1.4 synthetic") },
];
function fakeDrive(files: Stored[]) {
  const calls: string[] = [];
  const find = (id: string) => {
    const f = files.find((x) => x.id === id);
    if (!f) throw new Error("404 File not found");
    return f;
  };
  const client: DriveClient = {
    async getFile(id) {
      calls.push(`get:${id}`);
      const { bytes, ...meta } = find(id);
      // Drive reports a checksum for binary content only, never for Google Docs.
      if (meta.mimeType.startsWith("application/vnd.google-apps.")) return meta;
      const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
      return { ...meta, sha256Checksum: digest };
    },
    async download(id) {
      calls.push(`download:${id}`);
      return find(id).bytes;
    },
    async exportFile(id, mime) {
      calls.push(`export:${id}:${mime}`);
      return find(id).bytes;
    },
  };
  return { client, calls, files };
}

let owner: TestUser, projectId: string;
beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("drive-draft@example.test");
  const res = await requestAs(owner, "/api/projects", json("POST", { title: "Synthetic hall", category: "stage-design", chatType: "concept" }));
  projectId = ((await res.json()) as { id: string }).id;
});

/** The browser fetch, served by the worker with the owner's session. */
const fetcherFor = (user: TestUser, before?: (init: RequestInit) => Promise<void>): typeof fetch =>
  (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (before) await before(init);
    // Browser-only init (credentials, cache) has no meaning here; the session cookie is set instead.
    const { method, headers, body } = init;
    return requestAs(user, String(input), { method, headers, body });
  }) as typeof fetch;

function setup(drive = fakeDrive(folder())) {
  const pick = selectionFromPicker(
    { action: "picked", docs: [{ id: drive.files[0].id }, { id: drive.files[2].id }] },
    { selectionId: "sel_synthetic_e2e", ownerId: owner.id, projectId, now: T0 },
  );
  if (!pick.ok) throw new Error(pick.error);
  const receipts: ExchangeReceipt[] = [];
  let n = 0;
  const importFile = async (fileId: string) => {
    const r = await importSelectedFile({
      selection: pick.selection,
      fileId,
      ownerId: owner.id,
      projectId,
      connectionId: "conn_synthetic",
      connection: { revokedAt: null, expiresAt: null },
      exchangeId: `ex_synthetic_${++n}`,
      client: drive.client,
      sink: projectFileSink(env, owner.id),
      previous: receipts,
      now: new Date(T0.getTime() + n * 1000),
    });
    if (r.ok) receipts.push(r.receipt);
    return r;
  };
  return { drive, importFile, receipts };
}
const listFiles = async () =>
  ((await (await requestAs(owner, `/api/projects/${projectId}/files`)).json()) as { files?: { id: string }[] } | { id: string }[]);
const fileIds = async () => {
  const body = await listFiles();
  return (Array.isArray(body) ? body : body.files ?? []).map((f) => f.id);
};
const readDraft = async () => (await (await requestAs(owner, `/api/projects/${projectId}/brief-draft`)).json()) as BriefDraft;

describe("#146 Drive import → project Files → brief draft (local, feature off)", () => {
  it("stays unavailable", () => {
    expect(DRIVE_IMPORT_ENABLED).toBe(false);
  });

  it("attaches an authorized image as the strict file ref, and a reopened draft shows it ready", async () => {
    const { importFile } = setup();
    const r = await importFile("synthetic-selected-png-0001");
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt.status).toBe("applied");
    expect(Object.keys(r.reference!).sort()).toEqual(["fileId", "kind"]);
    expect(r.reference).toEqual({ kind: "file", fileId: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await fileIds()).toEqual([r.reference!.fileId]);

    const attached = await attachToDraft(projectId, r.reference!, fetcherFor(owner));
    expect(attached.kind).toBe("saved");

    // Reopen: a fresh read, as another tab or a reload would.
    const draft = await readDraft();
    expect(draft?.references).toEqual([
      { ref: r.reference, status: "ready", key: `${projectFilePrefix(owner.id, projectId)}${r.reference!.fileId}` },
    ]);
  });

  it("a duplicate import is unchanged, stores nothing new and does not rewrite the draft", async () => {
    const { importFile, drive } = setup();
    const first = await importFile("synthetic-selected-png-0001");
    if (!first.ok) throw new Error(first.error);
    await attachToDraft(projectId, first.reference!, fetcherFor(owner));
    const version = (await readDraft())!.version;

    const again = await importFile("synthetic-selected-png-0001");
    if (!again.ok) throw new Error(again.error);
    expect(again.receipt.status).toBe("unchanged");
    expect(again.reference).toBeNull();
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(1);

    // Same bytes under a new Drive revision: Files dedups to the same id, the draft already has it.
    drive.files[0].headRevisionId = "rev-b";
    const sameBytes = await importFile("synthetic-selected-png-0001");
    if (!sameBytes.ok) throw new Error(sameBytes.error);
    expect(sameBytes.reference).toEqual(first.reference);
    expect(await fileIds()).toHaveLength(1);
    const res = await attachToDraft(projectId, sameBytes.reference!, fetcherFor(owner));
    expect(res.kind).toBe("already");
    expect((await readDraft())!.version).toBe(version);
  });

  it("a stale revision conflicts, then reloads and keeps both the other tab's edit and the reference", async () => {
    const { importFile } = setup();
    // The draft exists, open in another tab.
    const seeded = await requestAs(owner, `/api/projects/${projectId}/brief-draft`, json("PUT", {
      baseVersion: 0, mutationId: "m_seed_synthetic", brief: "Synthetic brief", discipline: "stage", references: [], fields: {},
    }));
    const v1 = ((await seeded.json()) as { draft: BriefDraft }).draft.version;
    expect(v1).toBe(1);

    const r = await importFile("synthetic-selected-png-0001");
    if (!r.ok) throw new Error(r.error);

    // The other tab saves between our load and our first PUT.
    let raced = false, otherStatus = 0;
    const fetcher = fetcherFor(owner, async (init) => {
      if (init.method === "PUT" && !raced) {
        raced = true;
        const other = await requestAs(owner, `/api/projects/${projectId}/brief-draft`, json("PUT", {
          baseVersion: v1, mutationId: "m_other_tab_synthetic", brief: "Edited in the other tab", discipline: "stage", references: [], fields: {},
        }));
        otherStatus = other.status;
      }
    });
    const attached = await attachToDraft(projectId, r.reference!, fetcher);
    expect(raced).toBe(true);
    expect(otherStatus).toBe(200);
    expect(attached.kind).toBe("saved");

    const draft = (await readDraft())!;
    expect(draft.brief).toBe("Edited in the other tab");
    expect(draft.references.map((x) => x.ref)).toEqual([r.reference]);
    expect(draft.version).toBe(v1 + 2);
  });

  it("attaches a new Drive image to a draft whose earlier file was deleted; the old ref stays missing", async () => {
    const { importFile, drive } = setup();
    const first = await importFile("synthetic-selected-png-0001");
    if (!first.ok) throw new Error(first.error);
    expect((await attachToDraft(projectId, first.reference!, fetcherFor(owner))).kind).toBe("saved");
    // Deleted through the normal Files route, as a user would.
    expect((await requestAs(owner, `/api/projects/${projectId}/files/${first.reference!.fileId}`, { method: "DELETE" })).status).toBe(204);
    drive.files[0].headRevisionId = "rev-b";
    drive.files[0].bytes = pngNamed("selected-b");
    const second = await importFile("synthetic-selected-png-0001");
    if (!second.ok) throw new Error(second.error);
    expect(second.receipt.status).toBe("applied");
    expect((await attachToDraft(projectId, second.reference!, fetcherFor(owner))).kind).toBe("saved");
    expect((await readDraft()).references.map((r) => [r.ref, r.status])).toEqual([
      [first.reference, "missing"],
      [second.reference, "ready"],
    ]);
  });

  it("re-imports the same Drive revision after its project file was deleted", async () => {
    const { importFile, drive } = setup();
    const first = await importFile("synthetic-selected-png-0001");
    if (!first.ok) throw new Error(first.error);
    await attachToDraft(projectId, first.reference!, fetcherFor(owner));
    await requestAs(owner, `/api/projects/${projectId}/files/${first.reference!.fileId}`, { method: "DELETE" });
    expect((await readDraft()).references[0].status).toBe("missing");

    // Same revision in Drive: the receipt alone would say "unchanged" and store nothing.
    const again = await importFile("synthetic-selected-png-0001");
    if (!again.ok) throw new Error(again.error);
    expect(again.receipt.status).toBe("applied");
    expect(again.reference).toEqual(first.reference);
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(2);
    expect(await fileIds()).toEqual([first.reference!.fileId]);
    // The draft already names that file id: nothing to rewrite, and it reads ready again.
    expect((await attachToDraft(projectId, again.reference!, fetcherFor(owner))).kind).toBe("already");
    expect((await readDraft()).references[0].status).toBe("ready");
  });

  it("keeps the user's own uploads and leaves an unrelated project file alone", async () => {
    const { importFile } = setup();
    const asset = await requestAs(owner, "/api/assets", { method: "POST", body: pngNamed("uploaded-asset"), headers: { "Content-Type": "image/png" } });
    expect(asset.status).toBe(201);
    const assetRef = { kind: "asset" as const, key: ((await asset.json()) as { key: string }).key };
    const upload = async (bytes: Uint8Array, type: string, name: string) => {
      const res = await requestAs(owner, `/api/projects/${projectId}/files`, { method: "POST", body: bytes, headers: { "Content-Type": type, "X-Filename": name } });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    };
    const uploadedImage = await upload(pngNamed("uploaded-file"), "image/png", "Uploaded sketch.png");
    const unrelated = await upload(new TextEncoder().encode("%PDF-1.4 synthetic rider"), "application/pdf", "Rider.pdf");
    const seeded = await requestAs(owner, `/api/projects/${projectId}/brief-draft`, json("PUT", {
      baseVersion: 0, mutationId: "m_seed_uploads", brief: "Synthetic brief", discipline: "stage",
      references: [assetRef, { kind: "file", fileId: uploadedImage }], fields: {},
    }));
    expect(seeded.status).toBe(201);

    const r = await importFile("synthetic-selected-png-0001");
    if (!r.ok) throw new Error(r.error);
    expect((await attachToDraft(projectId, r.reference!, fetcherFor(owner))).kind).toBe("saved");
    const draft = await readDraft();
    expect(draft.references.map((x) => [x.ref, x.status])).toEqual([
      [assetRef, "ready"],
      [{ kind: "file", fileId: uploadedImage }, "ready"],
      [r.reference, "ready"],
    ]);
    expect(draft.brief).toBe("Synthetic brief");
    // The unrelated file is still a project file, untouched and not in the draft.
    expect((await fileIds()).sort()).toEqual([uploadedImage, unrelated, r.reference!.fileId].sort());
    const listed = (await (await requestAs(owner, `/api/projects/${projectId}/files`)).json()) as { id: string; name: string }[];
    expect(listed.find((f) => f.id === unrelated)?.name).toBe("Rider.pdf");
  });

  it("retries a save whose response was lost without adding the reference twice", async () => {
    const { importFile } = setup();
    const r = await importFile("synthetic-selected-png-0001");
    if (!r.ok) throw new Error(r.error);
    let dropped = 0;
    const lossy = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const { method, headers, body } = init;
      const res = await requestAs(owner, String(input), { method, headers, body });
      // The server applied the first PUT; the browser never saw the answer.
      if (method === "PUT" && dropped++ === 0) throw new TypeError("Failed to fetch");
      return res;
    }) as typeof fetch;
    expect((await attachToDraft(projectId, r.reference!, lossy)).kind).toBe("saved");
    const draft = await readDraft();
    expect(draft.version).toBe(1);
    expect(draft.references.map((x) => x.ref)).toEqual([r.reference]);
  });

  it("never fetches or stores the unselected file in the same folder", async () => {
    const { importFile, drive } = setup();
    const refused = await importFile("synthetic-unselected-0002");
    expect(refused).toEqual({ ok: false, error: "not_selected", status: 404 });
    await importFile("synthetic-selected-png-0001");
    expect(drive.calls.some((c) => c.includes("synthetic-unselected-0002"))).toBe(false);
    const stored = await fileIds();
    expect(stored).toHaveLength(1);
    const unselectedId = [...new Uint8Array(await crypto.subtle.digest("SHA-256", drive.files[1].bytes))]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(stored).not.toContain(unselectedId);
    expect(await env.BUCKET.head(`${projectFilePrefix(owner.id, projectId)}${unselectedId}`)).toBeNull();
  });

  it("a selected document stays a project file; the draft refuses it as a reference", async () => {
    const { importFile, drive } = setup();
    const r = await importFile("synthetic-selected-doc-0003");
    if (!r.ok) throw new Error(r.error);
    expect(drive.calls).toContain("export:synthetic-selected-doc-0003:application/pdf");
    expect(await fileIds()).toEqual([r.reference!.fileId]);
    const attached = await attachToDraft(projectId, r.reference!, fetcherFor(owner));
    expect(attached).toMatchObject({ kind: "refused", status: 400 });
    expect((await requestAs(owner, `/api/projects/${projectId}/brief-draft`)).status).toBe(404);
  });
});
