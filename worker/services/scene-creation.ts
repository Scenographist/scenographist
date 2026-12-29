import type { Env } from '../env';
import { DEFAULT_SCENE_BOUNDS, NO_BRIEF_TEXT, sampleContent, type CreationOutcome, type SceneBrief, type SceneCreation, type SceneFromTake } from '../../shared/scene-creation';
import { ASSUMED_SIZES_KEY, AXES, marksFromRows, type AssumedSize } from '../../shared/assumed-sizes';
import { sceneAssetKeys, sceneSchema, SceneValidationError, validateScene, type Scene } from '../../shared/scene';
import { defaultTakeCamera, takesSettings } from '../../shared/takes';
import { isOwnerSceneMedia } from '../lib/scene-media-access';
import { noRoom, requireEntitlement, room } from './entitlements';
import { ownedScene, repairProvenance } from './scene';
import { deriveStage } from './stage';
import { ownedProject } from '../routes/projects';
import { projectId, sceneId, takeId, now } from '../lib/ids';
import { ApiError } from '../lib/errors';
import { liveProject, liveScene } from '../db/deleted';
import { toScene, type SceneRow } from '../db/rows';

interface Receipt { request: string; project_id: string; scene_id: string; take_id: string; completed: number; created_at: string }
/** The request without its brief: what a pending receipt stores, and what says
 * whether two requests are the same one. */
const withoutBrief = (request: string) => {
  const { brief, ...rest } = JSON.parse(request) as SceneCreation;
  return { brief, rest: JSON.stringify(rest) };
};
/** The marks of a blank room. The request says which axes nobody gave, and is believed only
 * where the size is the default and not the project's own: a given size is never marked. */
function roomMarks({ bounds, assumedBounds = [] }: SceneCreation, venue: Partial<Scene['bounds']>) {
  const room: AssumedSize = {};
  for (const axis of AXES)
    if (assumedBounds.includes(axis) && bounds[axis] === DEFAULT_SCENE_BOUNDS[axis] && venue[axis] !== bounds[axis]) room[axis] = bounds[axis];
  return marksFromRows([], [], room);
}
const changed = () => new ApiError(409, 'Creation request changed; retry the original request or start a new scene');
const readReceipt = (env: Env, userId: string, requestId: string) =>
  env.DB.prepare('SELECT * FROM scene_creations WHERE user_id=? AND request_id=?').bind(userId, requestId).first<Receipt>();
/** Reserve this request's identities, or read those an earlier send reserved. */
async function reserve(env: Env, userId: string, requestId: string, asked: string, inProject: string): Promise<Receipt> {
  await env.DB.prepare('INSERT OR IGNORE INTO scene_creations(user_id,request_id,request,project_id,scene_id,take_id,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind(userId, requestId, asked, inProject, sceneId(), takeId(), now()).run();
  const receipt = (await readReceipt(env, userId, requestId))!;
  if (withoutBrief(receipt.request).rest !== asked) throw changed();
  return receipt;
}
// Each conditional write also checks completion inside the transaction. A
// concurrent replay cannot overwrite edits or resurrect a deleted scene.
const pending = 'SELECT 1 FROM scene_creations WHERE user_id=? AND request_id=? AND completed=0';
/** The scene, its Take 1 and the completed receipt: one batch, so all or none. */
function sceneStatements(env: Env, userId: string, requestId: string, receipt: Receipt, scene: Scene, encoded: string, stage = 'brief'): D1PreparedStatement[] {
  return [
    env.DB.prepare(`INSERT INTO scenes(id,user_id,project_id,title,discipline,bounds,graph,revision,created_at,updated_at,stage)
      SELECT ?,?,p.id,?,?,?,?,0,?,?,? FROM projects p WHERE p.id=? AND ${liveProject('p.id')} AND EXISTS (${pending})`)
      .bind(scene.id,userId,scene.title,scene.discipline,JSON.stringify(scene.bounds),JSON.stringify(scene),receipt.created_at,receipt.created_at,stage,scene.projectId,userId,requestId),
    env.DB.prepare(`INSERT INTO takes(id,scene_id,user_id,number,name,summary,snapshot,scene_revision,created_at)
      SELECT ?,?,?,1,'Take 1','first take',?,0,? WHERE EXISTS (${pending})`)
      .bind(receipt.take_id,scene.id,userId,JSON.stringify(scene),receipt.created_at,userId,requestId),
    env.DB.prepare('UPDATE scene_creations SET completed=1, request=? WHERE user_id=? AND request_id=? AND completed=0').bind(encoded,userId,requestId),
  ];
}
/** Run the batch. If its project was deleted meanwhile the scene is not inserted and
 * its take then fails, so ask again whether the target is still there: 404, not 500. */
async function commit(env: Env, statements: D1PreparedStatement[], stillThere: () => Promise<unknown>) {
  try { await env.DB.batch(statements); }
  catch (e) { await stillThere(); throw e; }
}
async function createdScene(env: Env, userId: string, receipt: Receipt): Promise<Scene> {
  const row = await env.DB.prepare(`SELECT * FROM scenes WHERE id=? AND user_id=? AND ${liveScene('scenes.id')}`).bind(receipt.scene_id,userId).first<SceneRow>();
  if (!row) throw new ApiError(409, 'This creation completed, but its scene was deleted; start a new scene');
  return toScene(row);
}
/** A retry resumes the same identities. Project, scene, first take and completion
 * commit together in one D1 batch; no credits, R2, generation or remote calls.
 * The brief is written only by that batch, so a creation that never completes
 * keeps none of its text (#362). */
export async function createFreeScene(env: Env, userId: string, input: SceneCreation): Promise<Scene> {
  const encoded = JSON.stringify(input), asked = withoutBrief(encoded);
  let receipt = await readReceipt(env, userId, input.requestId);
  if (receipt && withoutBrief(receipt.request).rest !== asked.rest) throw changed();
  const target = async () => input.project.kind === 'existing' ? ownedProject(env.DB, input.project.id, userId) : null;
  const project = await target();
  // A sample is laid out before anything is written, so one that does not fit
  // the requested bounds is refused with no receipt, project or scene.
  let content: Pick<Scene, 'objects' | 'settings'> = { objects: [], settings: {} };
  if (input.sample) {
    try { content = sampleContent(input.sample, input.bounds); }
    catch (e) { throw new ApiError(422, e instanceof Error ? e.message : 'The sample could not be laid out'); }
  } else {
    const marks = roomMarks(input, JSON.parse(project?.spatial_constraints ?? '{}'));
    if (marks) content.settings = { [ASSUMED_SIZES_KEY]: marks };
  }
  receipt ??= await reserve(env, userId, input.requestId, asked.rest, input.project.kind === 'existing' ? input.project.id : projectId());
  if (!receipt.completed) {
    const making = input.project.kind === 'new';
    if (making) await requireEntitlement(env, userId, 'project.modes', 'concept');
    const account = making ? await requireEntitlement(env, userId, 'project.count', 1) : null;
    const free = account ? room(account, 'project.count') : { sql: '1', args: [] };
    const scene: Scene = { id: receipt.scene_id, projectId: receipt.project_id, title: input.title,
      discipline: input.discipline, bounds: input.bounds, objects: content.objects, revision: 0,
      settings: { ...content.settings, takes: { currentTakeId: receipt.take_id, approvedTakeId: null, camera: defaultTakeCamera(input.bounds) } } };
    const statements: D1PreparedStatement[] = [];
    if (input.project.kind === 'new') statements.push(env.DB.prepare(`INSERT INTO projects(id,user_id,title,category,chat_type,status,design_intent,spatial_constraints,created_at,updated_at)
      SELECT ?,?,?,?,'concept','draft',?,?,?,? WHERE EXISTS (${pending}) AND ${free.sql}`)
      .bind(receipt.project_id, userId, input.project.title, input.project.category,
        JSON.stringify({styles:[],mood:'',colorPalette:'',budgetLevel:'medium'}), '{}', receipt.created_at, receipt.created_at, userId, input.requestId, ...free.args));
    statements.push(...sceneStatements(env, userId, input.requestId, receipt, scene, encoded));
    await commit(env, statements, async () => {
      await target();
      // Another request may have taken the last project meanwhile. Nothing was written, so a retry can still finish.
      const refusal = account && await noRoom(env, account, 'project.count');
      if (refusal) throw refusal;
    });
  }
  const scene = await createdScene(env, userId, receipt);
  // Checked last: a deleted scene took its brief along, so there is nothing to
  // compare. Of two first requests with different briefs, one committed.
  const kept = await env.DB.prepare('SELECT request FROM scene_creations WHERE user_id=? AND request_id=?').bind(userId, input.requestId).first<string>('request');
  if (kept === null || withoutBrief(kept).brief !== asked.brief) throw changed();
  return scene;
}

/** The frozen take as a new scene of the same project, or a refusal if it could
 * not be edited there. Files are referenced, not copied. */
function sceneOfTake(userId: string, snapshot: Scene, receipt: Pick<Receipt, 'project_id' | 'scene_id' | 'take_id'>, title: string): Scene {
  const scene: Scene = { ...snapshot, id: receipt.scene_id, projectId: receipt.project_id, title, revision: 0,
    // No job of the new scene will finish a world that was being generated when the take was saved.
    objects: snapshot.objects.map(o => o.kind === 'world' && ['queued', 'running'].includes(o.params.state as string)
      ? { ...o, params: { ...o.params, state: o.params.splatKey ? 'succeeded' : 'empty', generationTag: null } } : o),
    settings: { ...snapshot.settings, takes: { ...takesSettings(snapshot), currentTakeId: receipt.take_id, approvedTakeId: null } } };
  repairProvenance(scene.objects);
  // The checks every scene write makes (durable/SceneGraph.ts), which this one does not go through.
  if (!sceneSchema.safeParse(scene).success) throw new ApiError(422, 'This take was saved in a form that can no longer be edited');
  const violations = validateScene(scene);
  if (violations.length) throw new ApiError(422, new SceneValidationError(violations).message, violations);
  const keys = [...sceneAssetKeys(scene), ...scene.objects.flatMap(o =>
    [o.asset, ...(o.kind === 'world' ? [o.params.splatKey, o.params.colliderKey, o.params.meshKey] : [])])];
  if (keys.some(key => key && !isOwnerSceneMedia(userId, key as string, scene.projectId)))
    throw new ApiError(422, 'This take uses a file that does not belong to you');
  return scene;
}

const askedOfTake = (takeId: string, input: SceneFromTake) => JSON.stringify({ takeId, ...input });

/** The scene this exact request already made for this account, or null. Needs no
 * take, so a repeat is answered after the first scene is deleted. */
export async function repeatedSceneFromTake(env: Env, userId: string, takeId: string, input: SceneFromTake): Promise<Scene | null> {
  const receipt = await readReceipt(env, userId, input.requestId);
  return receipt?.completed && receipt.request === askedOfTake(takeId, input) ? createdScene(env, userId, receipt) : null;
}

/** Start another scene from a take the caller owns. The take and its scene are
 * only read. Same receipt as a free creation, so a retry returns the same scene
 * and creationOutcome answers for a lost reply; no credits, R2 or jobs. */
export async function createSceneFromTake(env: Env, userId: string, take: { id: string; scene_id: string; snapshot: string }, input: SceneFromTake): Promise<Scene> {
  const { project_id } = await ownedScene(env.DB, take.scene_id, userId);
  const snapshot = JSON.parse(take.snapshot) as Scene, asked = askedOfTake(take.id, input);
  // Laid out before anything is written, so a refused take leaves no receipt.
  // A retry is not checked again: its scene may already exist.
  if (!await readReceipt(env, userId, input.requestId))
    sceneOfTake(userId, snapshot, { project_id, scene_id: sceneId(), take_id: takeId() }, input.title);
  const receipt = await reserve(env, userId, input.requestId, asked, project_id);
  if (!receipt.completed) {
    const scene = sceneOfTake(userId, snapshot, receipt, input.title);
    await commit(env, sceneStatements(env, userId, input.requestId, receipt, scene, asked, deriveStage(scene, { handedOff: false })),
      () => ownedScene(env.DB, take.scene_id, userId));
  }
  return createdScene(env, userId, receipt);
}

/** The brief a scene was started from (#362): in the receipt of a free creation,
 * or on the breakdown confirmed into it. Read under the caller's own user id
 * and never copied into the scene, so a take, review link or export cannot carry it. */
export async function sceneBrief(env: Env, userId: string, sceneId: string): Promise<SceneBrief> {
  const row = await env.DB.prepare(`SELECT COALESCE(
      (SELECT json_extract(c.request,'$.brief') FROM scene_creations c WHERE c.user_id=s.user_id AND c.scene_id=s.id AND c.completed=1),
      (SELECT b.brief FROM breakdowns b WHERE b.user_id=s.user_id AND b.scene_id=s.id AND b.status='confirmed' AND b.brief<>? ORDER BY b.updated_at DESC LIMIT 1)
    ) AS brief FROM scenes s WHERE s.id=? AND s.user_id=? AND ${liveScene('s.id')}`)
    .bind(NO_BRIEF_TEXT, sceneId, userId).first<{ brief: string | null }>();
  if (!row) throw new ApiError(404, 'Scene not found');
  return { brief: row.brief };
}

/** Read only, the caller's own receipts only: did this request commit (#543)?
 * A receipt without completion committed nothing, so it reads as not found. */
export async function creationOutcome(env: Env, userId: string, requestId: string): Promise<CreationOutcome> {
  const row = await env.DB.prepare(`SELECT s.id, s.project_id, s.title FROM scene_creations c
    LEFT JOIN scenes s ON s.id=c.scene_id AND s.user_id=c.user_id AND ${liveScene('s.id')} AND ${liveProject('s.project_id')}
    WHERE c.user_id=? AND c.request_id=? AND c.completed=1`)
    .bind(userId, requestId).first<{ id: string | null; project_id: string; title: string }>();
  if (!row) throw new ApiError(404, 'No saved scene is recorded for this request', { account: userId });
  return row.id ? { state: 'saved', scene: { id: row.id, projectId: row.project_id, title: row.title } } : { state: 'deleted' };
}
