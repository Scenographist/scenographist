import type { Env } from '../env';
import { DEFAULT_SCENE_BOUNDS, NO_BRIEF_TEXT, sampleContent, type CreationOutcome, type SceneBrief, type SceneCreation } from '../../shared/scene-creation';
import { ASSUMED_SIZES_KEY, AXES, marksFromRows, type AssumedSize } from '../../shared/assumed-sizes';
import type { Scene } from '../../shared/scene';
import { defaultTakeCamera } from '../../shared/takes';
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
/** A retry resumes the same identities. Project, scene, first take and completion
 * commit together in one D1 batch; no credits, R2, generation or remote calls.
 * The brief is written only by that batch, so a creation that never completes
 * keeps none of its text (#362). */
export async function createFreeScene(env: Env, userId: string, input: SceneCreation): Promise<Scene> {
  const encoded = JSON.stringify(input), asked = withoutBrief(encoded);
  const lookup = () => env.DB.prepare('SELECT * FROM scene_creations WHERE user_id=? AND request_id=?')
    .bind(userId, input.requestId).first<Receipt>();
  let receipt = await lookup();
  if (receipt && withoutBrief(receipt.request).rest !== asked.rest) throw changed();
  const project = input.project.kind === 'existing' ? await ownedProject(env.DB, input.project.id, userId) : null;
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
  if (!receipt) {
    await env.DB.prepare('INSERT OR IGNORE INTO scene_creations(user_id,request_id,request,project_id,scene_id,take_id,created_at) VALUES(?,?,?,?,?,?,?)')
      .bind(userId, input.requestId, asked.rest, input.project.kind === 'existing' ? input.project.id : projectId(), sceneId(), takeId(), now()).run();
    receipt = (await lookup())!;
    if (withoutBrief(receipt.request).rest !== asked.rest) throw changed();
  }
  if (!receipt.completed) {
    const scene: Scene = { id: receipt.scene_id, projectId: receipt.project_id, title: input.title,
      discipline: input.discipline, bounds: input.bounds, objects: content.objects, revision: 0,
      settings: { ...content.settings, takes: { currentTakeId: receipt.take_id, approvedTakeId: null, camera: defaultTakeCamera(input.bounds) } } };
    // Each conditional write also checks completion inside the transaction. A
    // concurrent replay cannot overwrite edits or resurrect a deleted scene.
    const pending = 'SELECT 1 FROM scene_creations WHERE user_id=? AND request_id=? AND completed=0';
    const statements: D1PreparedStatement[] = [];
    if (input.project.kind === 'new') statements.push(env.DB.prepare(`INSERT INTO projects(id,user_id,title,category,chat_type,status,design_intent,spatial_constraints,created_at,updated_at)
      SELECT ?,?,?,?,'concept','draft',?,?,?,? WHERE EXISTS (${pending})`)
      .bind(receipt.project_id, userId, input.project.title, input.project.category,
        JSON.stringify({styles:[],mood:'',colorPalette:'',budgetLevel:'medium'}), '{}', receipt.created_at, receipt.created_at, userId, input.requestId));
    statements.push(env.DB.prepare(`INSERT INTO scenes(id,user_id,project_id,title,discipline,bounds,graph,revision,created_at,updated_at)
      SELECT ?,?,p.id,?,?,?,?,0,?,? FROM projects p WHERE p.id=? AND ${liveProject('p.id')} AND EXISTS (${pending})`)
      .bind(scene.id,userId,scene.title,scene.discipline,JSON.stringify(scene.bounds),JSON.stringify(scene),receipt.created_at,receipt.created_at,scene.projectId,userId,input.requestId));
    statements.push(env.DB.prepare(`INSERT INTO takes(id,scene_id,user_id,number,name,summary,snapshot,scene_revision,created_at)
      SELECT ?,?,?,1,'Take 1','first take',?,0,? WHERE EXISTS (${pending})`)
      .bind(receipt.take_id,scene.id,userId,JSON.stringify(scene),receipt.created_at,userId,input.requestId));
    statements.push(env.DB.prepare('UPDATE scene_creations SET completed=1, request=? WHERE user_id=? AND request_id=? AND completed=0').bind(encoded,userId,input.requestId));
    await env.DB.batch(statements);
  }
  const row = await env.DB.prepare(`SELECT * FROM scenes WHERE id=? AND user_id=? AND ${liveScene('scenes.id')}`).bind(receipt.scene_id,userId).first<SceneRow>();
  if (!row) throw new ApiError(409, 'This creation completed, but its scene was deleted; start a new scene');
  // Checked last: a deleted scene took its brief along, so there is nothing to
  // compare. Of two first requests with different briefs, one committed.
  const kept = await env.DB.prepare('SELECT request FROM scene_creations WHERE user_id=? AND request_id=?').bind(userId, input.requestId).first<string>('request');
  if (kept === null || withoutBrief(kept).brief !== asked.brief) throw changed();
  return toScene(row);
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
