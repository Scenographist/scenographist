import { useId, useRef, useState, type FormEvent } from 'react';
import * as THREE from 'three';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import type { RefusedEdit } from '@/hooks/use-scene';
import { duplicate, groupWith, linkedCopies, ungroup, withChildren, type Dimensions, type Placement } from '@/lib/native-edits';
import { composeNativeWorld, NATIVE_COMPOSITION_KEY, type NativeComposition } from '@shared/native/composition';
import { compileNativeRecipe, nativeRecipeSchema, type NativeRecipe } from '@shared/native/recipe';
import { blockoutSettings, paletteOf, type Scene, type SceneOp } from '@shared/scene';
import { NativeSharedEdit, type SharedEdit } from './native-shared-edit';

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

export function NativeStarters({ scene, disabled, onEdit, refused }: {
  scene: Scene;
  disabled: boolean;
  onEdit: (ops: SceneOp[]) => void;
  refused?: RefusedEdit | null;
}) {
  const saved = savedComposition(scene);
  const [selected, setSelected] = useState('');
  const [open, setOpen] = useState(false);
  const contentId = useId();
  const picker = useRef<HTMLSelectElement>(null);
  // The preview held the focus and is about to go.
  const endPreview = () => { picker.current?.focus(); setShared(null); };
  const [shared, setShared] = useState<SharedEdit | null>(null);
  const items = saved?.instances ?? [];
  const instance = items.find(item => item.id === selected) ?? items.at(-1);
  const recipe = saved?.definitions.find(definition => definition.id === instance?.definitionId);
  const structuralLock = blockoutSettings(scene).structureLocked;
  const off = disabled || structuralLock || !!instance?.locked;
  const name = (id: string) => {
    const index = items.findIndex(item => item.id === id), item = items[index];
    if (!item) return id;
    const label = item.definitionId === null
      ? `Group of ${items.filter(child => child.parentId === id).length}`
      : saved?.definitions.find(definition => definition.id === item.definitionId)?.name;
    return `${label} · ${index + 1}`;
  };
  const atCapacity = (saved?.definitions.length ?? 0) >= 64 || (saved?.instances.length ?? 0) >= 256;
  const refusedNativeEdit = refused?.ops.some(op => op.type === 'set scene setting' && op.key === NATIVE_COMPOSITION_KEY);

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
    <DialogTrigger aria-controls={open ? contentId : undefined} asChild><Button size="sm" variant="ghost" className="justify-start text-xs">Native assets</Button></DialogTrigger>
    <DialogContent id={contentId} className="max-h-[85dvh] overflow-auto">
      <DialogTitle>Native assets</DialogTitle>
      <DialogDescription>Place a free, editable starter asset. Dimensions are in metres.</DialogDescription>
      {structuralLock && <p className="text-sm">Structure is locked.</p>}
      {refusedNativeEdit && <p role="alert" className="text-sm text-destructive">{refused?.message}</p>}
      <div className="flex flex-wrap gap-2">
        {starterKinds.map(kind => <Button key={kind} size="sm" variant="outline" disabled={disabled || structuralLock || atCapacity}
          className="capitalize" onClick={() => add(kind)}>Add {kind}</Button>)}
      </div>
      {saved && instance && <>
        <label className="grid gap-1 text-sm">Native instance
          <select ref={picker} className="rounded border bg-background p-2" value={instance.id} onChange={event => { setSelected(event.target.value); setShared(null); }}>
            {items.map(item => <option key={item.id} value={item.id}>{name(item.id)}</option>)}
          </select>
        </label>
        <NativeDimensions key={`${instance.id}:${saved.revision}`} recipe={recipe} instance={instance} disabled={off} previewing={!!shared}
          onApply={(dimensions, placement) => {
            if (recipe && dimensions && linkedCopies(saved, instance).length > 1) {
              setShared({ instanceId: instance.id, dimensions, placement });
              return;
            }
            setShared(null);
            write({
              ...saved, revision: saved.revision + 1,
              definitions: saved.definitions.map(item => dimensions && item.id === recipe?.id
                ? { ...item, ...dimensions, revision: item.revision + 1 } as NativeRecipe : item),
              instances: saved.instances.map(item => item.id === instance.id ? { ...item, ...placement } : item),
            });
          }} />
        {shared && <NativeSharedEdit scene={scene} saved={saved} edit={shared} name={name} disabled={off}
          onCancel={endPreview} onApply={composition => { write(composition); endPreview(); }} />}
        <NativeCopies key={`copies:${instance.id}:${saved.revision}`} saved={saved} instance={instance} name={name} disabled={off}
          onApply={(composition, id) => { setShared(null); write(composition); setSelected(id); }} />
        {recipe && <NativePartEditor key={`parts:${instance.id}:${saved.revision}`} recipe={recipe} instance={instance}
          materials={paletteOf(scene)?.materials ?? []} disabled={off}
          onApply={updated => write({ ...saved, revision: saved.revision + 1,
            instances: saved.instances.map(item => item.id === updated.id ? updated : item),
          })} />}
      </>}
    </DialogContent>
  </Dialog>;
}

function NativeDimensions({ recipe, instance, disabled, previewing, onApply }: {
  /** None for a group, which only has a place. */
  recipe: NativeRecipe | undefined;
  instance: Instance;
  disabled: boolean;
  /** The preview below then holds the main action. */
  previewing: boolean;
  /** `dimensions` holds only the sizes that changed, or is null. */
  onApply: (dimensions: Dimensions | null, placement: Placement) => void;
}) {
  const [error, setError] = useState('');
  const dimensions = !recipe ? [] : recipe.kind === 'frame'
    ? [['width', 'Width'], ['height', 'Height'], ['depth', 'Depth'], ['openingWidth', 'Opening width'], ['openingHeight', 'Opening height']] as const
    : [['width', 'Width'], ['height', 'Height'], ['depth', 'Depth']] as const;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const changed = dimensions.map(([key]) => [key, Number(fields.get(key))] as const)
      .filter(([key, value]) => value !== recipe![key as keyof NativeRecipe]);
    const values: Dimensions = Object.fromEntries(changed);
    const proposed = nativeRecipeSchema.safeParse({ ...recipe, ...values });
    if (recipe && !proposed.success) {
      setError(proposed.error.issues[0].message);
      return;
    }
    setError('');
    const position = [Number(fields.get('x')), Number(fields.get('y')), Number(fields.get('z'))] as Instance['position'];
    onApply(changed.length ? values : null, { position, rotation: [instance.rotation[0], Number(fields.get('yaw')), instance.rotation[2]] });
  }
  return <form className="grid gap-3" onSubmit={submit}>
    <fieldset className="grid grid-cols-2 gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm">{recipe ? 'Geometry and placement' : 'Group placement'}</legend>
      {instance.parentId && <p className="col-span-2 text-xs text-muted-foreground">Position and yaw are relative to its group.</p>}
      {dimensions.map(([key, label]) => <label key={key} className="grid gap-1 text-xs">{label} (m)
        <input className="w-full rounded border bg-background p-2" name={key} type="number" step="any" min="0.001" max="100" required
          defaultValue={recipe?.[key as keyof NativeRecipe]} />
      </label>)}
      {['x', 'y', 'z', 'yaw'].map((key, index) => <label key={key} className="grid gap-1 text-xs">
        {index < 3 ? `Position ${key.toUpperCase()} (m)` : 'Yaw (degrees)'}
        <input className="w-full rounded border bg-background p-2" name={key} type="number" step="any" min="-1000000" max="1000000"
          required defaultValue={index < 3 ? instance.position[index] : instance.rotation[1]} />
      </label>)}
    </fieldset>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button type="submit" size="sm" variant={previewing ? 'outline' : 'default'} disabled={disabled}>Apply native edit</Button>
  </form>;
}

/** Linked copies and simple groups. Neither moves anything that is already placed. */
function NativeCopies({ saved, instance, name, disabled, onApply }: {
  saved: NativeComposition;
  instance: Instance;
  name: (id: string) => string;
  disabled: boolean;
  onApply: (composition: NativeComposition, selected: string) => void;
}) {
  const [target, setTarget] = useState('');
  const inside = withChildren(saved, instance.id);
  const room = 256 - saved.instances.length;
  const own = new Set(inside.map(item => item.id));
  const targets = saved.instances.filter(item => !own.has(item.id) && item.id !== instance.parentId);
  const newId = () => crypto.randomUUID();
  const width = Math.max(1, ...inside.map(item => saved.definitions.find(definition => definition.id === item.definitionId)?.width ?? 0));
  function copy() {
    const made = duplicate(saved, instance.id, width + 0.5, newId);
    onApply(made.composition, made.id);
  }
  function group() {
    const made = groupWith(saved, instance.id, target, newId);
    onApply(made.composition, made.id);
  }
  return <div className="grid gap-2">
    <Button size="sm" variant="outline" disabled={disabled || inside.length > room} onClick={copy}>
      Duplicate {instance.definitionId === null ? 'group' : 'as linked copy'}
    </Button>
    {inside.length > room && <p className="text-xs text-muted-foreground">A scene can hold 256 native objects.</p>}
    <details>
      <summary className="cursor-pointer py-2 text-sm">Grouping</summary>
      <div className="grid gap-2">
        <label className="grid gap-1 text-xs">Group with
          <select className="rounded border bg-background p-2" value={target} disabled={disabled || !targets.length} onChange={event => setTarget(event.target.value)}>
            <option value="">{targets.length ? 'Choose an object or group' : 'Nothing else to group with'}</option>
            {targets.map(item => <option key={item.id} value={item.id}>{name(item.id)}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={disabled || !target || room < 1} onClick={group}>Group</Button>
          {instance.parentId && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onApply(ungroup(saved, instance.id), instance.id)}>Take out of group</Button>}
        </div>
      </div>
    </details>
  </div>;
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
