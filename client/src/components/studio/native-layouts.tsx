import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { layoutProblem, NATIVE_LAYOUTS, nativeLayoutOps, type NativeLayout } from '@shared/native/layouts';
import type { Scene, SceneOp } from '@shared/scene';

/** Whole starting layouts made from the starter kit (#379). Offered while no native piece is placed. */
export function NativeLayouts({ scene, disabled, onAdd }: { scene: Scene; disabled: boolean; onAdd: (ops: SceneOp[], rootId: string) => void }) {
  const id = useId();
  return <section aria-labelledby={id} className="grid gap-2 text-sm">
    <h3 id={id} className="font-medium">Start with a layout</h3>
    <ul className="grid gap-2">
      {(Object.keys(NATIVE_LAYOUTS) as NativeLayout[]).map(kind => {
        const { label, adds } = NATIVE_LAYOUTS[kind], problem = layoutProblem(kind, scene);
        return <li key={kind} className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={disabled || !!problem} aria-describedby={`${id}-${kind}`}
            onClick={() => { const { ops, rootId } = nativeLayoutOps(kind, scene, () => crypto.randomUUID()); onAdd(ops, rootId); }}>{label}</Button>
          <span id={`${id}-${kind}`} className="text-xs text-muted-foreground">{problem ?? adds}</span>
        </li>;
      })}
    </ul>
  </section>;
}
