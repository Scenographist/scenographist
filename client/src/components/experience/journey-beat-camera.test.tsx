import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PLAYBACK_SETTINGS_KEY } from '@shared/playback/score';
import { journeyBeatSchema, VISIT_CAMERAS_WRITABLE, type JourneyBeat, type JourneyRoute } from '@shared/lens/experience/journey-views';
import type { Scene } from '@shared/scene';
import { creativeBeats } from '../../../../tests/fixtures/experience/creative-beats';
import { avScene } from '../../../../tests/fixtures/experience/av';
import { JourneyBeatEditor } from './journey-beat';

afterEach(cleanup);
function open({ cameraId, cameras = ['cam-a', 'cam-b'], cues = true, cameraLinks, onCue }: { cameraId?: string; cameras?: string[]; cues?: boolean; cameraLinks?: boolean; onCue?: () => void } = {}) {
  const base = avScene(), { plan, score } = creativeBeats(base);
  const route = plan.routes[0] as JourneyRoute;
  route.beats = route.beats!.map(beat => beat.stopId === 'stop-a2' && cameraId ? { ...beat, cameraId } : beat);
  const scene: Scene = { ...base, settings: { ...base.settings, [PLAYBACK_SETTINGS_KEY]: cues ? score : { ...score, cues: [] } },
    objects: [...base.objects, ...cameras.map(id => ({ ...base.objects[0], id, name: `Camera ${id}`, kind: 'camera' }) as Scene['objects'][number])] };
  const save = vi.fn(async (_beat: JourneyBeat) => {});
  render(<JourneyBeatEditor scene={scene} route={route} stopId="stop-a2" blocked={false} save={save} cameraLinks={cameraLinks} onCue={onCue} />);
  return save;
}

it('does not offer a new link in this release, and an ordinary edit keeps the one a visit has', async () => {
  // An earlier version refuses a scene with a link, so writing one waits for a later release.
  expect(VISIT_CAMERAS_WRITABLE).toBe(false);
  const save = open({ cameraId: 'cam-b' });
  expect(screen.getByText('3D camera · Camera cam-b')).toBeTruthy();
  expect(screen.queryByLabelText('3D camera')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save beat', hidden: true }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toMatchObject({ stopId: 'stop-a2', cameraId: 'cam-b' });
});
it('saves a beat without a link in the form every version reads', async () => {
  const save = open();
  fireEvent.click(screen.getByRole('button', { name: 'Save beat', hidden: true }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(JSON.stringify(save.mock.calls[0][0])).not.toContain('cameraId');
  expect(journeyBeatSchema.omit({ cameraId: true }).strict().safeParse(JSON.parse(JSON.stringify(save.mock.calls[0][0]))).success).toBe(true);
});
it('links and unlinks a camera once released', async () => {
  const save = open({ cameraLinks: true, cameraId: 'cam-b' }), picker = screen.getByLabelText('3D camera');
  fireEvent.change(picker, { target: { value: 'cam-a' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save beat', hidden: true }));
  await waitFor(() => expect(save.mock.calls[0]?.[0].cameraId).toBe('cam-a'));
  fireEvent.change(picker, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save beat', hidden: true }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1][0].cameraId).toBeUndefined();
});
it('names a camera and a cue that were deleted, and offers nothing to open', () => {
  open({ cameraId: 'cam-gone', cues: false, onCue: () => {} });
  expect(screen.getByText('3D camera · Unavailable (cam-gone)')).toBeTruthy();
  expect(screen.getByText('Cue unavailable · return-cut')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Open cue in Rehearsal' })).toBeNull();
});
