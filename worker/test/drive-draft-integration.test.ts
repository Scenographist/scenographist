/**
 * #146 local integration, feature off: a fake Picker selection and a fake Drive
 * client (synthetic bytes, no Google call) feed the real project Files storage
 * (#152) and the real brief draft compare-and-set (#134/#218) through the
 * client's own attach helper. Disposable: nothing here is wired to a route.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { lastSuccessfulExchange, type ExchangeReceipt } from "../../shared/connect-contract";
import type { BriefDraft, DraftReference } from "../../shared/brief-draft";
import {
  DRIVE_IMPORT_ENABLED,
  importSelectedFile,
  lastImport,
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
  /** The Drive grant as the route would read it when an import starts. */
  const grant: { revokedAt: string | null; expiresAt: string | null } = { revokedAt: null, expiresAt: null };
  let n = 0;
  const importFile = async (fileId: string) => {
    const r = await importSelectedFile({
      selection: pick.selection,
      fileId,
      ownerId: owner.id,
      projectId,
      connectionId: "conn_synthetic",
      connection: { ...grant },
      exchangeId: `ex_synthetic_${++n}`,
      client: drive.client,
      sink: projectFileSink(env, owner.id),
      previous: receipts,
      now: new Date(T0.getTime() + n * 1000),
    });
    if (r.ok) receipts.push(r.receipt);
    return r;
  };
  return { drive, importFile, receipts, grant };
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
    expect(again.reference).toEqual(first.reference);
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(1);
    expect((await attachToDraft(projectId, again.reference!, fetcherFor(owner))).kind).toBe("already");
    expect((await readDraft())!.version).toBe(version);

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

  it("an attach interrupted after the file was stored: re-importing the same version gives back the stored reference, and attaching completes once", async () => {
    const { importFile, drive, receipts } = setup();
    const first = await importFile("synthetic-selected-png-0001");
    if (!first.ok) throw new Error(first.error);
    // The tab closes before the draft save is sent: the file is stored, the draft never names it.
    const closed = await attachToDraft(projectId, first.reference!, fetcherFor(owner, async (init) => {
      if (init.method === "PUT") throw new TypeError("Failed to fetch");
    })).catch(() => ({ kind: "interrupted" }));
    expect(closed.kind).not.toBe("saved");
    expect((await readDraft())?.references ?? []).toEqual([]);
    expect(await fileIds()).toEqual([first.reference!.fileId]);
    const shown = lastImport(receipts, "synthetic-selected-png-0001");

    // The user picks the same file again: same version, no download, nothing new stored,
    // and the reference the draft is missing comes back with the unchanged receipt.
    const again = await importFile("synthetic-selected-png-0001");
    if (!again.ok) throw new Error(again.error);
    expect(again.receipt.status).toBe("unchanged");
    expect(again.reference).toEqual(first.reference);
    expect(again.name).toBe("Stage sketch.png");
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(1);
    expect(await fileIds()).toEqual([first.reference!.fileId]);
    // The version and time shown, and the last successful exchange, agree with the receipts.
    expect(lastImport(receipts, "synthetic-selected-png-0001")).toEqual(shown);
    expect(lastSuccessfulExchange(receipts)?.exchangeId).toBe(again.receipt.exchangeId);

    expect((await attachToDraft(projectId, again.reference!, fetcherFor(owner))).kind).toBe("saved");
    const draft = await readDraft();
    expect(draft.references).toEqual([
      { ref: first.reference, status: "ready", key: `${projectFilePrefix(owner.id, projectId)}${first.reference!.fileId}` },
    ]);
    // A third pick is unchanged again and the attach is a no-op.
    const third = await importFile("synthetic-selected-png-0001");
    if (!third.ok) throw new Error(third.error);
    expect((await attachToDraft(projectId, third.reference!, fetcherFor(owner))).kind).toBe("already");
    expect((await readDraft()).version).toBe(draft.version);
  });

  it("an unchanged reference whose file is deleted before the attach is refused by the draft, never ready, until the next pick stores it again", async () => {
    const { importFile, drive } = setup();
    const first = await importFile("synthetic-selected-png-0001");
    if (!first.ok) throw new Error(first.error);
    const again = await importFile("synthetic-selected-png-0001");
    if (!again.ok) throw new Error(again.error);
    expect(again.receipt.status).toBe("unchanged");
    // The file goes away between the pick and the attach (another tab, or the Files list).
    await requestAs(owner, `/api/projects/${projectId}/files/${again.reference!.fileId}`, { method: "DELETE" });
    const refused = await attachToDraft(projectId, again.reference!, fetcherFor(owner));
    expect(refused).toMatchObject({ kind: "refused", status: 400 });
    expect((await readDraft())?.references ?? []).toEqual([]);

    // Interrupted-attach recovery is the same pick: the deleted copy is not taken as stored,
    // so the same version is applied again under the same id and the one reference reads ready.
    const restored = await importFile("synthetic-selected-png-0001");
    if (!restored.ok) throw new Error(restored.error);
    expect(restored.receipt.status).toBe("applied");
    expect(restored.reference).toEqual(first.reference);
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(2);
    expect((await attachToDraft(projectId, restored.reference!, fetcherFor(owner))).kind).toBe("saved");
    const draft = await readDraft();
    expect(draft.references.map((r) => [r.ref, r.status])).toEqual([[first.reference, "ready"]]);
    expect((await attachToDraft(projectId, restored.reference!, fetcherFor(owner))).kind).toBe("already");
    expect((await readDraft()).version).toBe(draft.version);
  });

  it("an interrupted attach whose file was then deleted: the next pick stores it again and attaches once", async () => {
    const { importFile, drive } = setup();
    const first = await importFile("synthetic-selected-png-0001");
    if (!first.ok) throw new Error(first.error);
    await attachToDraft(projectId, first.reference!, fetcherFor(owner, async (init) => {
      if (init.method === "PUT") throw new TypeError("Failed to fetch");
    })).catch(() => null);
    await requestAs(owner, `/api/projects/${projectId}/files/${first.reference!.fileId}`, { method: "DELETE" });
    expect(await fileIds()).toEqual([]);

    const again = await importFile("synthetic-selected-png-0001");
    if (!again.ok) throw new Error(again.error);
    expect(again.receipt.status).toBe("applied");
    expect(again.reference).toEqual(first.reference);
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(2);
    expect((await attachToDraft(projectId, again.reference!, fetcherFor(owner))).kind).toBe("saved");
    // A completed attach followed by an identical import adds no second reference.
    const third = await importFile("synthetic-selected-png-0001");
    if (!third.ok) throw new Error(third.error);
    expect(third.receipt.status).toBe("unchanged");
    expect((await attachToDraft(projectId, third.reference!, fetcherFor(owner))).kind).toBe("already");
    expect((await readDraft()).references.map((r) => [r.ref, r.status])).toEqual([[first.reference, "ready"]]);
    expect(await fileIds()).toEqual([first.reference!.fileId]);
  });

  it("an attached reference survives an unrelated brief edit, and a re-pick after it is already", async () => {
    const { importFile } = setup();
    const first = await importFile("synthetic-selected-png-0001");
    if (!first.ok) throw new Error(first.error);
    expect((await attachToDraft(projectId, first.reference!, fetcherFor(owner))).kind).toBe("saved");
    // The brief form saves its text, carrying the references it loaded.
    const loaded = await readDraft();
    const edit = await requestAs(owner, `/api/projects/${projectId}/brief-draft`, json("PUT", {
      baseVersion: loaded.version, mutationId: "m_brief_text_synthetic", brief: "Edited brief text", discipline: loaded.discipline,
      references: loaded.references.map((r) => r.ref), fields: loaded.fields,
    }));
    expect(edit.status).toBe(200);
    const edited = await readDraft();
    expect(edited.brief).toBe("Edited brief text");
    expect(edited.references.map((r) => [r.ref, r.status])).toEqual([[first.reference, "ready"]]);
    const again = await importFile("synthetic-selected-png-0001");
    if (!again.ok) throw new Error(again.error);
    expect((await attachToDraft(projectId, again.reference!, fetcherFor(owner))).kind).toBe("already");
    expect((await readDraft()).version).toBe(edited.version);
  });

  it("after the user discards the draft, a re-pick of the same version attaches once to the fresh draft", async () => {
    const { importFile, drive } = setup();
    const first = await importFile("synthetic-selected-png-0001");
    if (!first.ok) throw new Error(first.error);
    expect((await attachToDraft(projectId, first.reference!, fetcherFor(owner))).kind).toBe("saved");
    // Before the discard, a re-pick is already in the draft.
    const before = await importFile("synthetic-selected-png-0001");
    if (!before.ok) throw new Error(before.error);
    expect((await attachToDraft(projectId, before.reference!, fetcherFor(owner))).kind).toBe("already");
    const discarded = await readDraft();
    const del = await requestAs(owner, `/api/projects/${projectId}/brief-draft?version=${discarded.version}`, { method: "DELETE" });
    expect(del.status).toBe(204);
    expect((await requestAs(owner, `/api/projects/${projectId}/brief-draft`)).status).toBe(404);
    // The project file outlives the draft; the re-pick is unchanged, returns it, and the attach
    // creates the fresh draft with it. Whatever version the route gives the fresh draft is used.
    const after = await importFile("synthetic-selected-png-0001");
    if (!after.ok) throw new Error(after.error);
    expect(after.receipt.status).toBe("unchanged");
    expect(after.reference).toEqual(first.reference);
    const created = await attachToDraft(projectId, after.reference!, fetcherFor(owner));
    expect(created.kind).toBe("saved");
    const fresh = await readDraft();
    expect(fresh.references.map((r) => [r.ref, r.status])).toEqual([[first.reference, "ready"]]);
    expect((await attachToDraft(projectId, after.reference!, fetcherFor(owner))).kind).toBe("already");
    expect((await readDraft()).version).toBe(fresh.version);
    expect(drive.calls.filter((c) => c.startsWith("download:"))).toHaveLength(1);
  });

  it("an attach loaded before a discard and saved after it: refused, reloaded, and the fresh draft holds only the reference", async () => {
    const { importFile } = setup();
    const r = await importFile("synthetic-selected-png-0001");
    if (!r.ok) throw new Error(r.error);
    const seeded = await requestAs(owner, `/api/projects/${projectId}/brief-draft`, json("PUT", {
      baseVersion: 0, mutationId: "synthetic-seed-0001", brief: "Synthetic text the user then discards", discipline: null, references: [], fields: {},
    }));
    expect(seeded.status).toBe(201);
    const loaded = await readDraft();
    // The attach has loaded that draft; the user discards it before the attach's save arrives.
    let discardedFirst = false;
    const delayed = fetcherFor(owner, async (init) => {
      if (init.method === "PUT" && !discardedFirst) {
        discardedFirst = true;
        const del = await requestAs(owner, `/api/projects/${projectId}/brief-draft?version=${loaded.version}`, { method: "DELETE" });
        expect(del.status).toBe(204);
      }
    });
    const attached = await attachToDraft(projectId, r.reference!, delayed);
    expect(discardedFirst).toBe(true);
    expect(attached.kind).toBe("saved");
    const fresh = await readDraft();
    // The save on the discarded version was refused; the reload found no draft, so the
    // retry created one. The discarded brief text is not revived; only the reference is kept.
    expect(fresh.brief).toBe("");
    expect(fresh.references.map((x) => [x.ref, x.status])).toEqual([[r.reference, "ready"]]);
    expect(await fileIds()).toEqual([r.reference!.fileId]);
  });

  it("a delayed attach of project A's file to project B is refused; B's draft and A's file are untouched", async () => {
    const { importFile } = setup();
    const a = await importFile("synthetic-selected-png-0001");
    if (!a.ok) throw new Error(a.error);
    const resB = await requestAs(owner, "/api/projects", json("POST", { title: "Synthetic hall B", category: "stage-design", chatType: "concept" }));
    const projectB = ((await resB.json()) as { id: string }).id;
    // The user navigated to B before A's attach ran; the helper is called with B's id.
    const crossed = await attachToDraft(projectB, a.reference!, fetcherFor(owner));
    expect(crossed).toMatchObject({ kind: "refused", status: 400 });
    expect((await requestAs(owner, `/api/projects/${projectB}/brief-draft`)).status).toBe(404);
    expect(await fileIds()).toEqual([a.reference!.fileId]);
    const bFiles = (await (await requestAs(owner, `/api/projects/${projectB}/files`)).json()) as { files?: unknown[] } | unknown[];
    expect(Array.isArray(bFiles) ? bFiles : bFiles.files ?? []).toEqual([]);
    // Back in project A: a re-pick of the same version is unchanged, returns the stored
    // reference, and the attach completes once in A's draft.
    const again = await importFile("synthetic-selected-png-0001");
    if (!again.ok) throw new Error(again.error);
    expect(again.receipt.status).toBe("unchanged");
    expect(again.reference).toEqual(a.reference);
    expect((await attachToDraft(projectId, again.reference!, fetcherFor(owner))).kind).toBe("saved");
    expect((await readDraft()).references.map((x) => [x.ref, x.status])).toEqual([[a.reference, "ready"]]);
    expect(await fileIds()).toEqual([a.reference!.fileId]);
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

/**
 * #146: the selected venue file changes in Drive after its first import. Each
 * step records the provider revision, the stored bytes, the project-file id,
 * the version and time the UI shows (lastImport) and what the Brief draft's
 * reference resolves to.
 */
describe("#146 a selected file changing at the source after its first import", () => {
  const sha = async (bytes: Uint8Array) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const storedBytes = async (fileId: string) => {
    const object = await env.BUCKET.get(`${projectFilePrefix(owner.id, projectId)}${fileId}`);
    return object ? new Uint8Array(await object.arrayBuffer()) : null;
  };
  const draftRefs = async () =>
    ((await readDraft())?.references ?? []).map((r) => ({ fileId: (r.ref as { fileId: string }).fileId, status: r.status }));
  const ID = "synthetic-selected-png-0001";

  async function firstImport() {
    const ctx = setup();
    const first = await ctx.importFile(ID);
    if (!first.ok) throw new Error(first.error);
    expect(await attachToDraft(projectId, first.reference!, fetcherFor(owner))).toMatchObject({ kind: "saved" });
    const before = {
      versionId: first.receipt.source.versionId,
      fileId: first.reference!.fileId,
      shown: lastImport(ctx.receipts, ID),
      draft: await draftRefs(),
    };
    expect(before.versionId).toBe("rev:rev-a");
    expect(before.fileId).toBe(await sha(ctx.drive.files[0].bytes));
    expect(await storedBytes(before.fileId)).toEqual(ctx.drive.files[0].bytes);
    expect(before.shown).toEqual({ versionId: "rev:rev-a", importedAt: first.receipt.at, exchangeId: first.receipt.exchangeId });
    expect(before.draft).toEqual([{ fileId: before.fileId, status: "ready" }]);
    return { ...ctx, before };
  }

  it("unchanged bytes under a new revision: new version shown, same project file, the draft resolves to the same bytes", async () => {
    const { importFile, receipts, drive, before } = await firstImport();
    drive.files[0].headRevisionId = "rev-b";
    drive.files[0].modifiedTime = "2026-12-09T13:00:00.000Z";
    const r = await importFile(ID);
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt).toMatchObject({ status: "applied", source: { versionId: "rev:rev-b" } });
    expect(r.reference).toEqual({ kind: "file", fileId: before.fileId });
    expect(await fileIds()).toEqual([before.fileId]);
    expect(await storedBytes(before.fileId)).toEqual(drive.files[0].bytes);
    expect(lastImport(receipts, ID)).toEqual({ versionId: "rev:rev-b", importedAt: r.receipt.at, exchangeId: r.receipt.exchangeId });
    expect(await attachToDraft(projectId, r.reference!, fetcherFor(owner))).toMatchObject({ kind: "already" });
    expect(await draftRefs()).toEqual(before.draft);
  });

  it("changed bytes under a new revision: a second project file; the draft keeps the old reference and gains the new one", async () => {
    const { importFile, receipts, drive, before } = await firstImport();
    drive.files[0] = { ...drive.files[0], headRevisionId: "rev-c", modifiedTime: "2026-12-09T13:05:00.000Z", bytes: pngNamed("selected-c") };
    const r = await importFile(ID);
    if (!r.ok) throw new Error(r.error);
    const newId = await sha(drive.files[0].bytes);
    expect(r.receipt).toMatchObject({ status: "applied", source: { versionId: "rev:rev-c" } });
    expect(r.reference).toEqual({ kind: "file", fileId: newId });
    expect(newId).not.toBe(before.fileId);
    expect((await fileIds()).sort()).toEqual([before.fileId, newId].sort());
    // The first revision's bytes are untouched: nothing is overwritten in place.
    expect(await storedBytes(before.fileId)).toEqual(pngNamed("selected-a"));
    expect(await storedBytes(newId)).toEqual(pngNamed("selected-c"));
    expect(lastImport(receipts, ID)).toMatchObject({ versionId: "rev:rev-c", importedAt: r.receipt.at });
    // Current semantics (owner decision pending): attaching appends, it does not replace.
    expect(await attachToDraft(projectId, r.reference!, fetcherFor(owner))).toMatchObject({ kind: "saved" });
    expect(await draftRefs()).toEqual([
      { fileId: before.fileId, status: "ready" },
      { fileId: newId, status: "ready" },
    ]);
  });

  it("a failed refresh is a refused source_unavailable receipt that writes nothing; the retry then applies", async () => {
    const { importFile, receipts, drive, before } = await firstImport();
    drive.files[0] = { ...drive.files[0], headRevisionId: "rev-d", modifiedTime: "2026-12-09T13:10:00.000Z", bytes: pngNamed("selected-d") };
    const download = drive.client.download;
    drive.client.download = async () => { throw new Error("503 backendError"); };
    const failed = await importFile(ID);
    if (!failed.ok) throw new Error(failed.error);
    expect(failed.receipt).toMatchObject({ status: "refused", error: "source_unavailable", source: { versionId: "rev:rev-d" }, revision: null });
    expect(failed.reference).toBeNull();
    expect(await fileIds()).toEqual([before.fileId]);
    expect(lastImport(receipts, ID)).toEqual(before.shown);
    expect(lastSuccessfulExchange(receipts)?.exchangeId).toBe(before.shown!.exchangeId);
    expect(await draftRefs()).toEqual(before.draft);

    drive.client.download = download;
    const retry = await importFile(ID);
    if (!retry.ok) throw new Error(retry.error);
    const newId = await sha(pngNamed("selected-d"));
    expect(retry.receipt).toMatchObject({ status: "applied", source: { versionId: "rev:rev-d" } });
    expect(retry.reference).toEqual({ kind: "file", fileId: newId });
    expect(await storedBytes(newId)).toEqual(pngNamed("selected-d"));
    expect(lastImport(receipts, ID)).toMatchObject({ versionId: "rev:rev-d", exchangeId: retry.receipt.exchangeId });
    expect(await draftRefs()).toEqual(before.draft);
  });
});

/**
 * #146: refreshes that overlap. Each import reads Drive metadata when it
 * starts; its download is held open until the test releases it, so two
 * refreshes can finish in the opposite order to the one they started in.
 */
describe("#146 overlapping refreshes and a grant revoked mid-refresh", () => {
  const ID = "synthetic-selected-png-0001";
  const sha = async (bytes: Uint8Array) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const draftRefs = async () => ((await readDraft())?.references ?? []).map((r) => (r.ref as { fileId: string }).fileId);

  /** Hold each download open: it captures the bytes at call time and resolves when released. */
  function holdDownloads(drive: ReturnType<typeof fakeDrive>) {
    const held: { release: () => void; fail: (e: Error) => void }[] = [];
    drive.client.download = (id) => {
      drive.calls.push(`download:${id}`);
      const bytes = drive.files.find((f) => f.id === id)!.bytes;
      return new Promise<Uint8Array>((resolve, reject) => held.push({ release: () => resolve(bytes), fail: reject }));
    };
    const started = async (count: number) => { while (held.length < count) await new Promise((r) => setTimeout(r, 1)); };
    return { held, started };
  }

  async function imported() {
    const ctx = setup();
    const first = await ctx.importFile(ID);
    if (!first.ok) throw new Error(first.error);
    expect(await attachToDraft(projectId, first.reference!, fetcherFor(owner))).toMatchObject({ kind: "saved" });
    return { ...ctx, first };
  }

  it("two refreshes of successive revisions finishing in reverse order: the newer revision is shown, both byte sets kept", async () => {
    const { importFile, receipts, drive, first } = await imported();
    const { held, started } = holdDownloads(drive);
    drive.files[0] = { ...drive.files[0], headRevisionId: "rev-e", bytes: pngNamed("selected-e") };
    const older = importFile(ID);
    await started(1);
    drive.files[0] = { ...drive.files[0], headRevisionId: "rev-f", bytes: pngNamed("selected-f") };
    const newer = importFile(ID);
    await started(2);
    held[1].release();
    const n = await newer;
    held[0].release();
    const o = await older;
    if (!n.ok || !o.ok) throw new Error("refused");
    expect(o.receipt).toMatchObject({ status: "applied", source: { versionId: "rev:rev-e" } });
    expect(n.receipt).toMatchObject({ status: "applied", source: { versionId: "rev:rev-f" } });
    expect(Date.parse(o.receipt.at)).toBeLessThan(Date.parse(n.receipt.at));
    // The older refresh finished last, but the shown version is the newer revision.
    expect(lastImport(receipts, ID)).toMatchObject({ versionId: "rev:rev-f", importedAt: n.receipt.at, exchangeId: n.receipt.exchangeId });
    expect(lastSuccessfulExchange(receipts)?.exchangeId).toBe(n.receipt.exchangeId);
    expect((await fileIds()).sort()).toEqual([first.reference!.fileId, await sha(pngNamed("selected-e")), await sha(pngNamed("selected-f"))].sort());
    // Nothing joins the draft on its own; replacement stays the owner's choice.
    expect(await draftRefs()).toEqual([first.reference!.fileId]);
  });

  for (const finishFirst of ["earlier", "later"] as const)
    it(`two refreshes of the same new revision, the ${finishFirst}-started finishing first: one applied, the other unchanged, one file`, async () => {
      const { importFile, receipts, drive, first } = await imported();
      const { held, started } = holdDownloads(drive);
      drive.files[0] = { ...drive.files[0], headRevisionId: "rev-g", bytes: pngNamed("selected-g") };
      const a = importFile(ID);
      await started(1);
      const b = importFile(ID);
      await started(2);
      const [winner, loser] = finishFirst === "earlier" ? [0, 1] : [1, 0];
      const results: Awaited<typeof a>[] = [];
      held[winner].release();
      results[winner] = await [a, b][winner];
      held[loser].release();
      results[loser] = await [a, b][loser];
      const [w, l] = [results[winner], results[loser]];
      if (!w.ok || !l.ok) throw new Error("refused");
      expect(w.receipt).toMatchObject({ status: "applied", source: { versionId: "rev:rev-g" } });
      expect(l.receipt).toMatchObject({ status: "unchanged", source: { versionId: "rev:rev-g" } });
      expect(l.reference).toEqual(w.reference);
      expect((await fileIds()).sort()).toEqual([first.reference!.fileId, await sha(pngNamed("selected-g"))].sort());
      expect(receipts.filter((r) => r.status === "applied" && r.source.versionId === "rev:rev-g")).toHaveLength(1);
      expect(lastImport(receipts, ID)).toEqual({ versionId: "rev:rev-g", importedAt: w.receipt.at, exchangeId: w.receipt.exchangeId });
      // A later sequential refresh keeps that time.
      const again = await importFile(ID);
      if (!again.ok) throw new Error(again.error);
      expect(again.receipt.status).toBe("unchanged");
      expect(lastImport(receipts, ID)).toMatchObject({ importedAt: w.receipt.at });
    });

  it("the same revision around a failed refresh: the retry and an overlapping refresh apply once", async () => {
    const { importFile, receipts, drive, first } = await imported();
    drive.files[0] = { ...drive.files[0], headRevisionId: "rev-k", bytes: pngNamed("selected-k") };
    const real = drive.client.download;
    drive.client.download = async () => { throw new Error("503 backendError"); };
    const failed = await importFile(ID);
    if (!failed.ok) throw new Error(failed.error);
    expect(failed.receipt).toMatchObject({ status: "refused", error: "source_unavailable" });
    drive.client.download = real;
    const { held, started } = holdDownloads(drive);
    const retry = importFile(ID);
    await started(1);
    const other = importFile(ID);
    await started(2);
    held[1].release();
    const o = await other;
    held[0].release();
    const r = await retry;
    if (!o.ok || !r.ok) throw new Error("refused");
    expect([o.receipt.status, r.receipt.status]).toEqual(["applied", "unchanged"]);
    expect(receipts.map((x) => x.status)).toEqual(["applied", "refused", "applied", "unchanged"]);
    expect((await fileIds()).sort()).toEqual([first.reference!.fileId, await sha(pngNamed("selected-k"))].sort());
    expect(lastImport(receipts, ID)).toMatchObject({ versionId: "rev:rev-k", importedAt: o.receipt.at });
    // The unchanged retry started earlier, so the newest success is the applied refresh.
    expect(lastSuccessfulExchange(receipts)?.exchangeId).toBe(o.receipt.exchangeId);
  });

  it("a grant revoked while a refresh is pending: the download fails, nothing is written, and the next refresh is refused before Drive", async () => {
    const { importFile, receipts, drive, grant, first } = await imported();
    const { held, started } = holdDownloads(drive);
    const shown = lastImport(receipts, ID);
    drive.files[0] = { ...drive.files[0], headRevisionId: "rev-h", bytes: pngNamed("selected-h") };
    const pending = importFile(ID);
    await started(1);
    // Revoked now; Drive then refuses the in-flight download, as Google does for a revoked token.
    grant.revokedAt = new Date().toISOString();
    held[0].fail(new Error("401 Unauthorized"));
    const r = await pending;
    if (!r.ok) throw new Error(r.error);
    expect(r.receipt).toMatchObject({ status: "refused", error: "source_unavailable", source: { versionId: "rev:rev-h" } });
    expect(await fileIds()).toEqual([first.reference!.fileId]);
    expect(lastImport(receipts, ID)).toEqual(shown);
    expect(lastSuccessfulExchange(receipts)?.exchangeId).toBe(first.receipt.exchangeId);

    const calls = drive.calls.length;
    expect(await importFile(ID)).toEqual({ ok: false, error: "connection_revoked", status: 401 });
    expect(drive.calls).toHaveLength(calls);
    expect(lastSuccessfulExchange(receipts)?.exchangeId).toBe(first.receipt.exchangeId);
    expect(await draftRefs()).toEqual([first.reference!.fileId]);
  });
});
