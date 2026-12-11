import { beforeEach, describe, expect, it } from 'vitest';
import type { Scene } from '../../shared/scene';
import type { Take } from '../../shared/takes';
import { addStopFade, EditHistory, retime, setTrigger } from '../../shared/playback/authoring';
import { disableDangling, saveScore, scoreBatch, type ScoreDraft, type ScoreIo } from '../../shared/playback/persist';
import { emptyScore, PLAYBACK_SETTINGS_KEY, readScore, type Score } from '../../shared/playback/score';
import { resolveTargets, snapshotTargets } from '../../shared/playback/targets';
import { seconds } from '../../shared/playback/ticks';
import { json, requestAs, resetDatabase, type TestUser } from './helpers';
import { read, sceneFor } from './lens-helpers';
import { threeRoomScene } from '../../tests/fixtures/playback/three-room';

const fade = (score: Score, stopId: string, light: string, at = 4) => {
  const r = addStopFade(score, { stopId, lightId: light, at: seconds(at), level: 0.8, frames: 48 });
  if (!r.ok) throw new Error(r.error);
  return r.score;
};
/** The scene ops API as the rehearsal adapter uses it; `lose` drops the next response after it is applied. */
function io(user: TestUser, sceneId: string, opts: { lose?: boolean } = {}): ScoreIo & { posts: number } {
  const self = {
    posts: 0,
    async save(batch: unknown) {
      self.posts++;
      const r = await requestAs(user, `/api/scenes/${sceneId}/ops`, json('POST', batch));
      if (opts.lose) { opts.lose = false; throw new TypeError('Network response lost'); }
      if (r.status === 409) return { status: 409 as const };
      expect(r.status).toBe(200);
      return { status: 200 as const, revision: ((await r.json()) as Scene).revision };
    },
    async load() {
      const s = await read(user, sceneId);
      const stored = readScore(s.settings[PLAYBACK_SETTINGS_KEY]);
      return { revision: s.revision, score: stored.status === 'ok' ? stored.score : null };
    },
  };
  return self;
}
const draftOf = (scene: Scene, score: Score, base: Score | null = null): ScoreDraft => ({ source: { sceneId: scene.id, revision: scene.revision, takeId: null }, base, score });

describe('#386 revisioned score saving through the scene ops API', () => {
  beforeEach(() => resetDatabase());

  it('saves the first cue as a scene setting and reopens it unchanged', async () => {
    const { user, scene } = await sceneFor('score-save@example.invalid', 'stage');
    const score = fade(emptyScore(), 'stop-b', 'light-b');
    const out = await saveScore(io(user, scene.id), draftOf(scene, score), scene.id);
    expect(out).toMatchObject({ ok: true, how: 'saved', revision: scene.revision + 1 });
    const reopened = await read(user, scene.id);
    expect(reopened.settings[PLAYBACK_SETTINGS_KEY]).toEqual(score);
  });

  it('binds a draft to its scene and refuses to save a frozen take', () => {
    const scene = { id: 'scene-1', revision: 3 } as Scene;
    const score = emptyScore();
    expect(scoreBatch(draftOf(scene, score), 'scene-2')).toEqual({ ok: false, error: 'This score belongs to a different scene; reload the rehearsal panel' });
    expect(scoreBatch({ source: { sceneId: 'scene-1', revision: 3, takeId: 'take-a' }, base: null, score }, 'scene-1'))
      .toEqual({ ok: false, error: 'Take take-a is frozen; its score cannot change. Edit the live scene instead.' });
    expect(scoreBatch(draftOf(scene, score), 'scene-1')).toEqual({ ok: true, batch: { baseRevision: 3, ops: [{ type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score }] } });
  });

  it('refuses a stale cue change at the server and stores nothing from it', async () => {
    const { user, scene } = await sceneFor('score-stale@example.invalid', 'stage');
    const first = fade(emptyScore(), 'stop-a', 'light-a');
    await saveScore(io(user, scene.id), draftOf(scene, first), scene.id);
    const stale = await requestAs(user, `/api/scenes/${scene.id}/ops`, json('POST', scoreBatch(draftOf(scene, fade(emptyScore(), 'stop-x', 'light-x')), scene.id).ok
      ? { baseRevision: scene.revision, ops: [{ type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: fade(emptyScore(), 'stop-x', 'light-x') }] } : null));
    expect(stale.status).toBe(409);
    expect((await read(user, scene.id)).settings[PLAYBACK_SETTINGS_KEY]).toEqual(first);
  });

  it('merges two tabs editing different cues', async () => {
    const { user, scene } = await sceneFor('score-tabs@example.invalid', 'stage');
    const base = fade(fade(emptyScore(), 'stop-a', 'light-a', 2), 'stop-b', 'light-b', 6);
    const saved = await saveScore(io(user, scene.id), draftOf(scene, base), scene.id);
    if (!saved.ok) throw new Error(saved.error);
    const at = { ...scene, revision: saved.revision };
    const [a, b] = base.cues.map((c) => c.id);
    const tab1 = retime(base, a, seconds(3)); const tab2 = retime(base, b, seconds(8));
    if (!tab1.ok || !tab2.ok) throw new Error('edit');
    expect(await saveScore(io(user, scene.id), draftOf(at, tab1.score, base), scene.id)).toMatchObject({ ok: true, how: 'saved' });
    const second = await saveScore(io(user, scene.id), draftOf(at, tab2.score, base), scene.id);
    expect(second).toMatchObject({ ok: true, how: 'merged' });
    const stored = (await read(user, scene.id)).settings[PLAYBACK_SETTINGS_KEY] as Score;
    expect(stored.cues.map((c) => [c.id, (c.trigger as { at: number }).at])).toEqual([[a, seconds(3)], [b, seconds(8)]]);
  });

  it('refuses simultaneous edits to the same cue usefully and keeps the local draft', async () => {
    const { user, scene } = await sceneFor('score-same@example.invalid', 'stage');
    const base = fade(emptyScore(), 'stop-a', 'light-a', 2);
    const saved = await saveScore(io(user, scene.id), draftOf(scene, base), scene.id);
    if (!saved.ok) throw new Error(saved.error);
    const at = { ...scene, revision: saved.revision };
    const id = base.cues[0].id;
    const t1 = retime(base, id, seconds(3)), t2 = retime(base, id, seconds(5));
    if (!t1.ok || !t2.ok) throw new Error('edit');
    await saveScore(io(user, scene.id), draftOf(at, t1.score, base), scene.id);
    const mine = draftOf(at, t2.score, base);
    const refused = await saveScore(io(user, scene.id), mine, scene.id);
    expect(refused).toEqual({ ok: false, error: `cue ${id} also changed in another tab. Your version is kept here as a draft; reload to see theirs, then reapply your change.`, draft: mine });
    expect(((await read(user, scene.id)).settings[PLAYBACK_SETTINGS_KEY] as Score).cues[0].trigger).toEqual({ type: 'manual', at: seconds(3) });
  });

  it('recovers a lost acknowledgement as the same operation, without a second write', async () => {
    const { user, scene } = await sceneFor('score-lost@example.invalid', 'stage');
    const score = fade(emptyScore(), 'stop-c', 'light-c');
    const lossy = io(user, scene.id, { lose: true });
    expect(await saveScore(lossy, draftOf(scene, score), scene.id)).toMatchObject({ ok: true, how: 'already-saved', revision: scene.revision + 1 });
    expect(lossy.posts).toBe(1);
    expect((await read(user, scene.id)).revision).toBe(scene.revision + 1);
  });

  it('keeps an earlier frozen take on its own score bytes after the live score changes', async () => {
    const { user, scene } = await sceneFor('score-take@example.invalid', 'stage');
    const a = fade(emptyScore(), 'stop-b', 'light-b');
    await saveScore(io(user, scene.id), draftOf(scene, a), scene.id);
    const take = (await (await requestAs(user, `/api/scenes/${scene.id}/takes`, json('POST', { name: 'Take A' }))).json()) as Take;
    const live = await read(user, scene.id);
    const b = retime(a, a.cues[0].id, seconds(9));
    if (!b.ok) throw new Error(b.error);
    expect(await saveScore(io(user, scene.id), draftOf(live, b.score, a), scene.id)).toMatchObject({ ok: true });
    const frozen = (await (await requestAs(user, `/api/takes/${take.id}`)).json()) as Take;
    expect(JSON.stringify(frozen.snapshot!.settings[PLAYBACK_SETTINGS_KEY])).toBe(JSON.stringify(a));
  });

  it('undo restores cue time and trigger; redo keeps the cue and track IDs', () => {
    const base = fade(emptyScore(), 'stop-b', 'light-b');
    const id = base.cues[0].id, track = base.tracks[0].id;
    const h = new EditHistory(base);
    const r1 = retime(base, id, seconds(7)); if (!r1.ok) throw new Error(r1.error); h.apply(r1.score, 'retime');
    const r2 = setTrigger(h.present, id, { type: 'time', at: seconds(7) }); if (!r2.ok) throw new Error(r2.error); h.apply(r2.score, 'trigger change');
    h.undo(); h.undo();
    expect(h.present.cues[0].trigger).toEqual({ type: 'manual', at: seconds(4) });
    h.redo(); h.redo();
    expect(h.present.cues[0]).toMatchObject({ id, trigger: { type: 'time', at: seconds(7) } });
    expect(h.present.tracks.map((t) => t.id)).toEqual([track]);
  });

  it('disables cues whose targets are missing in a take, without guessing replacements', () => {
    const scene = threeRoomScene();
    let score = fade(emptyScore(), 'stop-b', 'light-b');
    score = fade(score, 'stop-gone', 'light-gone', 8);
    const { targets, zones } = snapshotTargets(scene);
    const res = resolveTargets(score, { takeId: 'take-a', digest: '', targets, assetDigests: {}, zones, source: 'double' });
    const { playable, disabled } = disableDangling(score, res);
    expect(disabled).toEqual([{ cueId: 'cue-stop-gone-1', reason: 'Missing stop stop-gone in this take' }]);
    expect(playable.cues.map((c) => c.id)).toEqual(['cue-stop-b-1']);
    expect(playable.tracks.map((t) => t.id)).toEqual(['trk-light-b-intensity']);
  });
});
