import { describe, expect, it } from 'vitest';
import { composeNativeWorld, nativeRegenerationDiff } from '../../../shared/native/composition';
import { Euler, Matrix4, Vector3, Quaternion } from 'three';
const definition = {version:1,units:'m',id:'panel',revision:0,name:'Panel',kind:'panel',width:2,height:1,depth:.1};
const group = {id:'group',definitionId:null,parentId:null,position:[10,0,5],rotation:[0,90,0],locked:false,materialOverrides:{}};
const child = {id:'child',definitionId:'panel',parentId:'group',position:[2,0,0],rotation:[0,0,0],locked:false,materialOverrides:{'native:panel:body':'red'}};
const world = {version:1,units:'m',id:'world',revision:3,definitions:[definition],instances:[group,child]};
describe('native parent-relative world composition', () => {
  it('places the rotated child at (10,0,3), preserves local values and instance overrides on reopen', () => {
    const result = composeNativeWorld(world);
    expect(result.instances[1].worldMatrix.slice(12,15)).toEqual([10,0,3]);
    expect(result.instances[1].position).toEqual([2,0,0]);
    expect(composeNativeWorld(JSON.parse(JSON.stringify(world)))).toEqual(result);
    expect(world.instances[1]).toEqual(child);
  });
  it('shares a definition across distinct instances and previews unchanged siblings without rewriting them', () => {
    const next = {...world,revision:4,instances:[...world.instances,{...child,id:'duplicate',materialOverrides:{}}]};
    const result = composeNativeWorld(next);
    expect(result.world.definitions).toHaveLength(1);
    const diff = nativeRegenerationDiff(world,next,3);
    expect(diff.addedIds).toEqual(['duplicate']);expect(diff.changedIds).toEqual([]);
    expect(diff.applicable).toBe(true);expect(diff.previewOnly).toBe(true);
    const again = nativeRegenerationDiff(next,{...next,revision:5},4);
    expect(again.addedIds).toEqual([]);expect(again.changedIds).toEqual([]);
  });
  it('regenerates definition dimensions while retaining instance IDs and assigned material', () => {
    const next = {...world,revision:4,definitions:[{...definition,revision:1,width:3}]};
    expect(nativeRegenerationDiff(world,next,3).changedIds).toEqual(['child']);
    expect(composeNativeWorld(next).instances[1].materialOverrides).toEqual(child.materialOverrides);
  });
  it('treats a definition list reorder as unchanged and reports inherited movement by instance ID', () => {
    const definitions = [definition, {...definition,id:'spare'}];
    const previous = {...world,definitions};
    const proposed = {...previous,revision:4,definitions:[...definitions].reverse(),instances:[{...group,position:[11,0,5]},child]};
    const diff = nativeRegenerationDiff(previous,proposed,3);
    expect(diff.definitionsChanged).toBe(false);
    expect(diff.changedDefinitionIds).toEqual([]);
    expect(diff.changedIds).toEqual(['group','child']);
    const moved = diff.instanceChanges.find(instance => instance.id === 'child');
    expect(moved?.after.worldMatrix.slice(12,15)).toEqual([11,0,3]);
    expect(moved?.retainedMaterialOverrides).toEqual([{featureId:'native:panel:body',materialId:'red'}]);
  });
  it('returns one unmatched override when its member disappears instead of silently applying', () => {
    const diff = nativeRegenerationDiff(world,{...world,revision:4,instances:[group]},3);
    expect(diff.removedOverrides).toEqual([{instanceId:'child',featureId:'native:panel:body',materialId:'red'}]);
    expect(diff.applicable).toBe(false);
  });
  it('matches independent Three transforms for nested mixed-axis rotations', () => {
    const input = {...world,instances:[{...group,rotation:[17,-31,65]},{...child,rotation:[-12,8,49]}]};
    const local = (i: typeof group) => new Matrix4().compose(new Vector3(...i.position),new Quaternion().setFromEuler(new Euler(...i.rotation.map(n => n*Math.PI/180) as [number,number,number],'ZYX')),new Vector3(1,1,1));
    const expected = local(input.instances[0]).multiply(local(input.instances[1])).toArray();
    composeNativeWorld(input).instances[1].worldMatrix.forEach((n,i) => expect(n).toBeCloseTo(expected[i],12));
  });
  it('refuses moving an existing member into a locked destination group', () => {
    const other = {...group,id:'locked',locked:true};
    const before = {...world,instances:[...world.instances,other]};
    const after = {...before,revision:4,instances:[group,{...child,parentId:'locked'},other]};
    expect(() => nativeRegenerationDiff(before,after,3)).toThrow(/Locked native destination/);
  });
  it('refuses stale edits, locked ancestors, new children under locked parents and locked definition changes', () => {
    expect(() => nativeRegenerationDiff(world,{...world,revision:4},2)).toThrow(/Stale/);
    const locked = {...world,instances:[{...group,locked:true},child]};
    expect(() => nativeRegenerationDiff(locked,{...locked,revision:4,instances:[{...group,locked:true},{...child,position:[3,0,0]}]},3)).toThrow(/Locked/);
    expect(() => nativeRegenerationDiff(locked,{...locked,revision:4,instances:[...locked.instances,{...child,id:'new'}]},3)).toThrow(/Locked/);
    expect(() => nativeRegenerationDiff(locked,{...locked,revision:4,definitions:[{...definition,width:4}]},3)).toThrow(/Locked/);
  });
  it.each([
    [group,{...child,parentId:'missing'}], [group,child,child],
    [{...group,parentId:'child'},child], [group,{...child,definitionId:'missing'}],
    [group,{...child,materialOverrides:{'foreign:feature':'red'}}],
    [group,{...child,rotation:[Infinity,0,0]}],
  ])('rejects invalid identity/ancestry/transform/override inputs: %o', (...instances) => {
    expect(() => composeNativeWorld({...world,instances})).toThrow();
  });
});
