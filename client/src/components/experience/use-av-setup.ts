import { useEffect, useMemo, useRef, useState } from 'react';
import type { Scene, SceneOp } from '@shared/scene';
import {
  avEvidenceHandoff, avOf, avOp, emptyAv, resolveAvInput, savedAvSchema, type AvSetupKey, type SavedAv,
} from '@shared/lens/experience/av-scene';
import type { RefusedEdit } from '@/hooks/use-scene';

export function useAvSetup(scene: Scene, key: AvSetupKey, disabled: boolean, refused?: RefusedEdit | null) {
  const stored = avOf(scene, key), signature = JSON.stringify(stored);
  const [draft, setDraft] = useState<SavedAv>(() => stored ?? emptyAv());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const loaded = useRef({ sceneId: scene.id, signature });
  const submission = useRef<{ value: SavedAv; startedAt: number; waited: boolean } | null>(null);

  useEffect(() => {
    if (loaded.current.sceneId !== scene.id) {
      submission.current = null;
      setSaving(false);
      setDraft(stored ?? emptyAv());
      setError('');
      loaded.current = { sceneId: scene.id, signature };
      return;
    }
    const attempt = submission.current;
    // The pending Studio snapshot is optimistic. Keep each draft until its own save is acknowledged.
    if (disabled) {
      if (attempt) attempt.waited = true;
      return;
    }
    if (attempt) {
      const acknowledged = signature === JSON.stringify(savedAvSchema.parse(attempt.value));
      const rejection = refused && Date.parse(refused.time) >= attempt.startedAt
        && refused.ops.some(op => op.type === 'set scene setting' && op.key === key);
      if (acknowledged) {
        setDraft(stored ?? emptyAv());
        setError('');
      } else if (attempt.waited || rejection) {
        setDraft(attempt.value);
        setError(rejection ? refused!.message : 'AV setup was not saved. Review the scene and retry.');
      } else return;
      submission.current = null;
      setSaving(false);
      loaded.current = { sceneId: scene.id, signature };
      return;
    }
    if (loaded.current.signature !== signature) {
      setDraft(stored ?? emptyAv());
      setError('');
      loaded.current = { sceneId: scene.id, signature };
    }
  }, [scene.id, key, signature, disabled, refused?.time]);

  const { parsed, resolved, report } = useMemo(() => {
    const parsed = savedAvSchema.safeParse(draft);
    if (!parsed.success) return { parsed, resolved: null, report: null };
    return { parsed, resolved: resolveAvInput(parsed.data, scene), report: avEvidenceHandoff(scene, parsed.data, key) };
  }, [scene, draft, key]);
  // A successful identical write need not change the setting signature.
  const canonical = parsed.success && resolved ? { ...parsed.data, input: resolved } : null;
  const dirty = JSON.stringify(canonical ?? draft) !== signature;

  return {
    draft, setDraft, error, setError, saving, dirty, parsed, report, resolved,
    save(onEdit: (ops: SceneOp[]) => void) {
      if (!canonical || !dirty || disabled || submission.current) return;
      submission.current = { value: canonical, startedAt: Date.now(), waited: false };
      setSaving(true);
      setDraft(canonical);
      setError('');
      onEdit([avOp(canonical, key)]);
    },
    discard() {
      setDraft(stored ?? emptyAv());
      setError('');
    },
  };
}
