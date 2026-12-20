import { useState, type FormEvent } from 'react';
import * as THREE from 'three';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { composeNativeWorld, NATIVE_COMPOSITION_KEY, type NativeComposition } from '@shared/native/composition';
import { compileNativeRecipe, nativeRecipeSchema, type NativeRecipe } from '@shared/native/recipe';
import { takesSettings } from '@shared/takes';
import { blockoutSettings, paletteOf, type Scene, type SceneOp } from '@shared/scene';

type Instance = NativeComposition['instances'][number];
const starterKinds = ['panel', 'frame', 'platform'] as const;

function savedComposition(scene: Scene): NativeComposition | undefined {
  return scene.settings[NATIVE_COMPOSITION_KEY] as NativeComposition | undefined;
}

/** Draw the same analytic boxes used by the native GLB writer. Each instance
 * has its own transform and material bindings, even when sharing a recipe.
 */
export function hasNativeGeometry(scene: Scene) {
  return savedComposition(scene)?.instances.some(instance => instance.definitionId !== null) ?? false;
}

export function nativeCompositionMeshes(scene: Scene) {
  const saved = savedComposition(scene);
  if (!saved) return;
  const { world, instances } = composeNativeWorld(saved);
  const recipes = new Map(world.definitions.map(recipe => [recipe.id, compileNativeRecipe(recipe)]));
  const palette = new Map(paletteOf(scene)?.materials.map(material => [material.id, material]) ?? []);
  const root = new THREE.Group();
  const geometry = new Map<string, THREE.BoxGeometry>();
  for (const instance of instances) {
    if (instance.definitionId === null) continue;
    const group = new THREE.Group();
    group.matrix.fromArray(instance.worldMatrix);
    group.matrixAutoUpdate = false;
    for (const feature of recipes.get(instance.definitionId)!.features) {
      let box = geometry.get(feature.id);
      if (!box) {
        box = new THREE.BoxGeometry(...feature.size);
        geometry.set(feature.id, box);
      }
      const materialId = instance.materialOverrides[feature.id];
      const material = materialId ? palette.get(materialId) : undefined;
      const mesh = new THREE.Mesh(box, new THREE.MeshStandardMaterial({
        color: material?.color ?? 0x9aa6a0,
        roughness: material?.roughness ?? 0.8,
        metalness: material?.metalness ?? 0,
      }));
      mesh.position.set(...feature.center);
      mesh.name = instance.partEdits?.[feature.id]?.name ?? feature.name;
      group.add(mesh);
    }
    root.add(group);
  }
  return root;
}

export function NativeStarters({ scene, disabled, onEdit, onPreview }: {
  scene: Scene;
  disabled: boolean;
  onEdit: (ops: SceneOp[]) => void;
  onPreview: (takeId: string) => void;
}) {
  const saved = savedComposition(scene);
  const [selected, setSelected] = useState('');
  const [open, setOpen] = useState(false);
  const [sealing, setSealing] = useState(false);
  const [sealError, setSealError] = useState('');
  const takeId = takesSettings(scene).currentTakeId;
  async function preview() {
    if (!takeId) return;
    setSealing(true);
    setSealError('');
    try {
      const response = await fetch(`/api/takes/${encodeURIComponent(takeId)}/native-world/v1`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(problem?.error ?? 'Could not seal the frozen take');
      }
      onPreview(takeId);
      setOpen(false);
    } catch (error) {
      setSealError(error instanceof Error ? error.message : 'Could not preview the frozen take');
    } finally {
      setSealing(false);
    }
  }

  const items = saved?.instances.filter(instance => instance.definitionId !== null) ?? [];
  const instance = items.find(item => item.id === selected) ?? items.at(-1);
  const recipe = saved?.definitions.find(definition => definition.id === instance?.definitionId);
  const structuralLock = blockoutSettings(scene).structureLocked;

  const write = (world: NativeComposition) => onEdit([{ type: 'set scene setting', key: NATIVE_COMPOSITION_KEY, value: world }]);
  function add(kind: NativeRecipe['kind']) {
    const world = saved ?? { version: 1, id: crypto.randomUUID(), units: 'm', revision: -1, definitions: [], instances: [] };
    const id = crypto.randomUUID();
    const dimensions = kind === 'platform' ? { width: 2, height: 0.25, depth: 2 } :
      { width: 3, height: 2, depth: kind === 'frame' ? 0.1 : 0.2 };
    const definition: NativeRecipe = {
      version: 1, units: 'm', id, revision: 0, kind, name: `${kind[0].toUpperCase()}${kind.slice(1)} ${items.length + 1}`,
      ...dimensions, ...(kind === 'frame' ? { openingWidth: 2, openingHeight: 1.5 } : {}),
    } as NativeRecipe;
    const placed: Instance = {
      id: crypto.randomUUID(), definitionId: id, parentId: null,
      position: [items.length % 5 * 3.5, 0, Math.floor(items.length / 5) * 4],
      rotation: [0, 0, 0], locked: false, materialOverrides: {},
    };
    write({ ...world, revision: world.revision + 1, definitions: [...world.definitions, definition], instances: [...world.instances, placed] });
    setSelected(placed.id);
  }

  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button size="sm" variant="ghost" className="justify-start text-xs">Native assets</Button></DialogTrigger>
    <DialogContent className="max-h-[85dvh] overflow-auto">
      <DialogTitle>Native assets</DialogTitle>
      <DialogDescription>Place an editable starter asset. Dimensions are in metres.</DialogDescription>
      <div className="flex flex-wrap gap-2">
        {starterKinds.map(kind => <Button key={kind} size="sm" variant="outline" disabled={disabled || structuralLock || (saved?.definitions.length ?? 0) >= 64}
          className="capitalize" onClick={() => add(kind)}>Add {kind}</Button>)}
      </div>
      {saved && instance && recipe && <>
        <label className="grid gap-1 text-sm">Native instance
          <select className="rounded border bg-background p-2" value={instance.id} onChange={event => setSelected(event.target.value)}>
            {items.map((item, index) => <option key={item.id} value={item.id}>{saved.definitions.find(definition => definition.id === item.definitionId)?.name} · {index + 1}</option>)}
          </select>
        </label>
        <Button size="sm" variant="outline" disabled={disabled || structuralLock || saved.instances.length >= 256}
          onClick={() => {
            const linked: Instance = { ...instance, id: crypto.randomUUID(),
              position: [instance.position[0] + 3.5, instance.position[1], instance.position[2]] };
            write({ ...saved, revision: saved.revision + 1, instances: [...saved.instances, linked] });
            setSelected(linked.id);
          }}>Add linked instance</Button>
        <NativeDimensions key={`${instance.id}:${saved.revision}`} recipe={recipe} instance={instance}
          disabled={disabled || structuralLock || instance.locked}
          onApply={(definition, position, rotation) => write({
            ...saved, revision: saved.revision + 1,
            definitions: saved.definitions.map(item => item.id === recipe.id ? definition : item),
            instances: saved.instances.map(item => item.id === instance.id ? { ...item, position, rotation } : item),
          })} />
        <NativePartEditor key={`parts:${instance.id}:${saved.revision}`} recipe={recipe} instance={instance}
          materials={paletteOf(scene)?.materials ?? []} disabled={disabled || structuralLock || instance.locked}
          onApply={updated => write({ ...saved, revision: saved.revision + 1,
            instances: saved.instances.map(item => item.id === updated.id ? updated : item),
          })} />
        <p className="text-xs text-muted-foreground">Create a take after editing to include your latest changes in the frozen preview.</p>
        <Button size="sm" variant="outline" disabled={disabled || sealing || !takeId} onClick={() => void preview()}>
          {sealing ? 'Opening frozen preview…' : 'Preview current frozen take'}
        </Button>
        {sealError && <p role="alert" className="text-sm text-destructive">{sealError}</p>}
      </>}
    </DialogContent>
  </Dialog>;
}

function NativeDimensions({ recipe, instance, disabled, onApply }: {
  recipe: NativeRecipe;
  instance: Instance;
  disabled: boolean;
  onApply: (recipe: NativeRecipe, position: Instance['position'], rotation: Instance['rotation']) => void;
}) {
  const [error, setError] = useState('');
  const dimensions = recipe.kind === 'frame'
    ? [['width', 'Width'], ['height', 'Height'], ['depth', 'Depth'], ['openingWidth', 'Opening width'], ['openingHeight', 'Opening height']] as const
    : [['width', 'Width'], ['height', 'Height'], ['depth', 'Depth']] as const;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const changed = dimensions.some(([key]) => Number(fields.get(key)) !== recipe[key as keyof typeof recipe]);
    const proposed = nativeRecipeSchema.safeParse({
      ...recipe, revision: recipe.revision + Number(changed),
      ...Object.fromEntries(dimensions.map(([key]) => [key, Number(fields.get(key))])),
    });
    if (!proposed.success) {
      setError(proposed.error.issues[0].message);
      return;
    }
    setError('');
    const position = [Number(fields.get('x')), Number(fields.get('y')), Number(fields.get('z'))] as Instance['position'];
    onApply(proposed.data, position, [instance.rotation[0], Number(fields.get('yaw')), instance.rotation[2]]);
  }
  return <form className="grid gap-3" onSubmit={submit}>
    <fieldset className="grid grid-cols-2 gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm">Geometry and placement</legend>
      {dimensions.map(([key, label]) => <label key={key} className="grid gap-1 text-xs">{label} (m)
        <input className="w-full rounded border bg-background p-2" name={key} type="number" step="any" min="0.001" max="100" required
          defaultValue={key in recipe ? recipe[key as keyof typeof recipe] : undefined} />
      </label>)}
      {['x', 'y', 'z', 'yaw'].map((key, index) => <label key={key} className="grid gap-1 text-xs">
        {index < 3 ? `Position ${key.toUpperCase()} (m)` : 'Yaw (degrees)'}
        <input className="w-full rounded border bg-background p-2" name={key} type="number" step="any" min="-1000000" max="1000000"
          required defaultValue={index < 3 ? instance.position[index] : instance.rotation[1]} />
      </label>)}
    </fieldset>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button type="submit" size="sm" disabled={disabled}>Apply native edit</Button>
  </form>;
}


function NativePartEditor({ recipe, instance, materials, disabled, onApply }: {
  recipe: NativeRecipe;
  instance: Instance;
  materials: { id: string; name: string }[];
  disabled: boolean;
  onApply: (instance: Instance) => void;
}) {
  const features = compileNativeRecipe(recipe).features;
  const [selected, setSelected] = useState(features[0].id);
  const feature = features.find(candidate => candidate.id === selected)!;
  const stored = instance.partEdits?.[selected];
  const locked = stored?.locked ?? false;
  const name = stored?.name ?? feature.name;
  const material = instance.materialOverrides[selected] ?? null;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const editedName = locked ? name : String(fields.get('part-name') ?? '').trim();
    if (!editedName) return;
    onApply({
      ...instance,
      partEdits: { ...instance.partEdits, [selected]: { name: editedName, locked: fields.has('part-lock') } },
      materialOverrides: locked ? instance.materialOverrides : { ...instance.materialOverrides, [selected]: String(fields.get('part-material') ?? '') || null },
    });
  }
  return <details>
    <summary className="cursor-pointer py-2 text-sm">Semantic parts</summary>
    <label className="grid gap-1 text-xs">Native part
      <select className="rounded border bg-background p-2" value={selected} onChange={event => setSelected(event.target.value)}>
        {features.map(item => <option key={item.id} value={item.id}>{instance.partEdits?.[item.id]?.name ?? item.name}</option>)}
      </select>
    </label>
    <form key={selected} className="mt-2 grid gap-2" onSubmit={submit}>
      <label className="grid gap-1 text-xs">Part name
        <input name="part-name" className="rounded border bg-background p-2" required maxLength={120} defaultValue={name} disabled={locked || disabled} />
      </label>
      <label className="grid gap-1 text-xs">Instance material
        <select name="part-material" className="rounded border bg-background p-2" defaultValue={material ?? ''} disabled={locked || disabled}>
          <option value="">Recipe material</option>
          {materials.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 text-xs"><input name="part-lock" type="checkbox" defaultChecked={locked} disabled={disabled} /> Lock part</label>
      <Button type="submit" size="sm" disabled={disabled}>Apply part edit</Button>
    </form>
  </details>;
}
