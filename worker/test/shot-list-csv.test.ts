// The shot list as CSV in a film package (#563).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { unzipSync, strFromU8 } from "fflate";
import "../../shared/registrations";
import { hasShots, SHOT_CSV, SHOT_HEADER, writeShotCsv } from "../../shared/export/shot-list-csv";
import { fileUnits } from "../../shared/export/file-units";
import { PACKAGE_INFO_PATH } from "../../shared/export/package-info";
import { filmContinuityScene } from "../../tests/fixtures/exports/film-continuity";
import { handleQueueBatch, type QueueBody } from "../queue";
import { requestedOptions } from "../routes/exports";
import { parseCsv } from "../services/export/csv";
import { json, registerUser, requestAs, resetDatabase } from "./helpers";
import { createScene, edit, getScene } from "./scene-fixtures";
import { shotBoard } from "../../shared/lens/film/shot-board";
import type { Scene, SceneOp } from "../../shared/scene";

const source = { revision: 4, take: { number: 2, name: "B" } };
const table = (text: string) => {
  const [header, ...rows] = parseCsv(text);
  return { header, rows: rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]]))) };
};

describe("the table", () => {
  it("has one row per shot with its own camera, frames, focus and marks", () => {
    const scene = filmContinuityScene(), { header, rows } = table(writeShotCsv(scene, source));
    expect(header).toEqual(SHOT_HEADER);
    const mark = scene.objects.find((o) => o.id === "mark-a")!.name;
    // Two cameras share the name "Cam", so the ID tells them apart.
    expect(rows).toEqual([
      expect.objectContaining({ Order: "1", "Shot ID": "shot-0", Shot: "1", Size: "MS", "Lens (mm)": "50", "Camera height (m)": "3", Movement: "locked off", "Camera ID": "cam-0", Camera: "Cam",
        "Camera Y (m, up)": "3", "First frame": "1", Frames: "48", "Frames per second": "24", "Focus distance (m)": "1.25", "Focus from": "shot", Marks: `performer: ${mark}`,
        "LED wall ID": "wall-coverage", "Framing notes": "Pinned blocking", Notes: "", Source: 'take 2 "B", scene revision 4' }),
      expect.objectContaining({ Order: "2", "Shot ID": "shot-1", "Camera ID": "cam-1", Camera: "Cam", "First frame": "49", "Focus distance (m)": "0.5", "Focus from": "camera", Marks: "" }),
    ]);
  });
  it("leaves unset values blank, names what is missing, and cannot start a formula", () => {
    const scene = filmContinuityScene(), { shots } = scene.settings["lens-film"] as { shots: Record<string, unknown>[] };
    shots[0].notes = '=HYPERLINK("x"), "said"\nnew line';
    (shots[0].continuity as { range: { rate: object } }).range.rate = { num: 24000, den: 1001 };
    delete shots[1].continuity;
    scene.objects = scene.objects.filter((o) => o.id !== "mark-a" && o.id !== "cam-1");
    const { rows: [first, second] } = table(writeShotCsv(scene, source));
    expect(first).toMatchObject({ Notes: '\'=HYPERLINK("x"), "said"\nnew line', "Frames per second": "24000/1001", Marks: "performer: mark-a (not in this package)" });
    expect(second).toMatchObject({ "Camera ID": "cam-1", Camera: "not in this package", "Camera X (m)": "", "First frame": "", Frames: "", "Frames per second": "", "Focus distance (m)": "", "Focus from": "", "LED wall ID": "" });
    // Every cell that comes from the scene, IDs included.
    const formula = '=HYPERLINK("https://example.test","open")', hostile = filmContinuityScene();
    const shot = (hostile.settings["lens-film"] as { shots: Record<string, unknown>[] }).shots[0];
    Object.assign(shot, { id: formula, cameraId: formula, movement: formula, notes: formula });
    Object.assign(shot.continuity as object, { ledWallId: formula, framingNotes: formula, marks: [{ objectId: formula, role: "prop" }] });
    hostile.objects[0].id = hostile.objects[0].name = formula;
    const [cells] = table(writeShotCsv(hostile, { revision: 4, take: { number: 2, name: formula } })).rows;
    expect(Object.entries(cells).filter(([, v]) => v.includes("HYPERLINK")).map(([k]) => k)).toEqual(["Shot ID", "Movement", "Camera ID", "Camera", "Marks", "LED wall ID", "Framing notes", "Notes", "Source"]);
    for (const [name, value] of Object.entries(cells)) expect([name, /^\s*[=+@-]/.test(value)]).toEqual([name, false]);
    expect(hasShots({ settings: {} })).toBe(false);
    expect(fileUnits("film-shots", SHOT_CSV, "imperial")).toBe("metres, millimetres (lens) and frames");
  });
});

describe("take A after take B is approved (#563)", () => {
  beforeEach(resetDatabase);
  it("reopens as it was saved, with the shot's own focus and notes", async () => {
    const user = await registerUser("reopen-a@example.test"), { id: sceneId } = await createScene(user), film = filmContinuityScene();
    const change = async (ops: SceneOp[]) => expect((await edit(user, sceneId, ops)).status).toBe(200);
    const ok = async (path: string, body?: object) => {
      const response = await requestAs(user, path, body && json("POST", body));
      expect(response.ok).toBe(true);
      return response.json();
    };
    const save = async (name: string) => (await ok(`/api/scenes/${sceneId}/takes`, { name }) as { id: string }).id;
    const snapshot = (id: string) => env.DB.prepare("SELECT snapshot FROM takes WHERE id = ?").bind(id).first<string>("snapshot");
    const now = async () => { const { objects, settings } = await getScene(user, sceneId); return { objects, film: settings["lens-film"] }; };
    const board = async (id: string) => (await shotBoard(JSON.parse((await snapshot(id))!) as Scene)).shots;

    await change([...film.objects.map(({ provenance: _p, ...object }) => ({ type: "add", object }) as SceneOp), { type: "set scene setting", key: "lens-film", value: film.settings["lens-film"] }]);
    const a = await save("A"), savedA = await snapshot(a), sceneA = await now();

    // B moves the first shot's mark, and drops that shot's own focus and notes.
    const next = structuredClone(film.settings["lens-film"]) as { shots: { continuity: { focusOverride_m: number | null; framingNotes: string } }[] };
    await change([{ type: "move", id: "mark-a", position: { x: 1, y: 0.5, z: -3 } }]);
    const moved = await save("Moved mark");
    const [beforeMove, afterMove] = [await board(a), await board(moved)];
    expect(afterMove.map((s, i) => s.dependencyDigest !== beforeMove[i].dependencyDigest)).toEqual([true, false]);
    expect(afterMove[0].optics!.focusDistance).toBe(1.25);
    Object.assign(next.shots[0].continuity, { focusOverride_m: null, framingNotes: "Changed for B" });
    await change([{ type: "set scene setting", key: "lens-film", value: next }]);
    const b = await save("B"), savedB = await snapshot(b);
    await ok(`/api/takes/${b}/approve`, {});
    expect(await snapshot(a)).toBe(savedA);
    expect(await now()).not.toEqual(sceneA);

    await ok(`/api/takes/${a}/restore`, {});
    expect(await now()).toEqual(sceneA);
    expect((sceneA.film as typeof next).shots[0].continuity).toMatchObject({ focusOverride_m: 1.25, framingNotes: "Pinned blocking" });
    expect([await snapshot(a), await snapshot(b)]).toEqual([savedA, savedB]);
    // Looking at A again does not withdraw B's approval.
    const { settings } = await getScene(user, sceneId);
    expect((settings.takes as { approvedTakeId: string }).approvedTakeId).toBe(b);
  });
});

describe("the package", () => {
  beforeEach(resetDatabase);
  it("carries the table from its take, and adds nothing to one queued before or without shots", async () => {
    const queued: QueueBody[] = [];
    vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
      for (const m of messages) queued.push(m.body as QueueBody);
      return {} as QueueSendBatchResponse;
    });
    const user = await registerUser("shot-csv@example.test"), made = await createScene(user);
    const start = async (options: object) => {
      const response = await requestAs(user, `/api/scenes/${made.id}/exports`, json("POST", { kind: "previs", options }));
      expect(response.status).toBe(202);
      return (await response.json() as { id: string }).id;
    };
    const finish = async (id: string) => {
      while (queued.length) {
        const messages = queued.splice(0).map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
        await handleQueueBatch({ queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
      }
      return unzipSync(new Uint8Array(await (await requestAs(user, `/api/exports/${id}/archive`)).arrayBuffer()));
    };
    const save = async () => await (await requestAs(user, `/api/scenes/${made.id}/takes`, json("POST", { name: "A" }))).json() as { id: string; number: number };
    const empty = await finish(await start({ takeId: (await save()).id }));
    expect(Object.keys(empty)).not.toContain(SHOT_CSV);

    const film = filmContinuityScene();
    const objects = film.objects.map(({ provenance: _p, ...object }) => ({ type: "add", object }) as SceneOp);
    const edited = await edit(user, made.id, [...objects, { type: "set scene setting", key: "lens-film", value: film.settings["lens-film"] }]);
    expect(edited.status).toBe(200);
    const revision = (await getScene(user, made.id)).revision, { id: takeId, number } = await save();
    const id = await start({ takeId }), files = await finish(id);
    const { rows } = table(strFromU8(files[SHOT_CSV]));
    expect(rows.map((r) => [r["Shot ID"], r.Source])).toEqual([0, 1].map((i) => [`shot-${i}`, `take ${number} "A", scene revision ${revision}`]));
    const listed = await (await requestAs(user, `/api/exports/${id}`)).json() as { files: { path: string; status: string }[] };
    expect(listed.files.find((f) => f.path === SHOT_CSV)).toMatchObject({ status: "succeeded" });

    // As a package queued by the release before this one: no stamp, no row.
    const old = await start({ takeId });
    const stored = await env.DB.prepare("SELECT options FROM export_packages WHERE id = ?").bind(old).first<string>("options");
    expect(requestedOptions(stored!)).toEqual({ takeId });
    await env.DB.batch([
      env.DB.prepare("UPDATE export_packages SET options = json_remove(options, '$.shotListWriterProfile') WHERE id = ?").bind(old),
      env.DB.prepare("DELETE FROM export_files WHERE package_id = ? AND path = ?").bind(old, SHOT_CSV),
    ]);
    const before = await finish(old);
    expect(Object.keys(before)).not.toContain(SHOT_CSV);
    // Nor does the package's own list name a file it does not have.
    for (const made of [files, before])
      expect((JSON.parse(strFromU8(made[PACKAGE_INFO_PATH])) as { files: { path: string }[] }).files.map((f) => f.path).sort()).toEqual(Object.keys(made).sort());
    expect(before["previs/shot-list.pdf"]).toEqual(files["previs/shot-list.pdf"]);
  });
});
