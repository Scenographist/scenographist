import { describe, expect, it, vi } from 'vitest';
import { Euler, Matrix4, Vector3 } from 'three';
import { unzipSync, strFromU8 } from 'fflate';
import { rigMvr, inspectRig, generalSceneDescription, gdtfFileName, mvrWarnings, beamAlignment } from '../../shared/export/mvr';
import { mvrTransform } from '../../shared/export/mvr-transform';
import { stagePlanShapes } from '../../shared/export/plans';
import type { Scene } from '../../shared/scene';
import rigs from '../../tests/fixtures/mvr/rigs.json';
import { DOMParser } from '@xmldom/xmldom';

const source = () => structuredClone(rigs[0].scene) as Scene;
const frame = (x=0,y=0,z=0,rx=0,ry=0,rz=0) => ({ position:{x,y,z},rotation:{x:rx,y:ry,z:rz} });
function matrix(f: ReturnType<typeof frame>) {
  return new Matrix4().makeRotationFromEuler(new Euler(f.rotation.x*Math.PI/180,f.rotation.y*Math.PI/180,f.rotation.z*Math.PI/180,'ZYX')).setPosition(f.position.x,f.position.y,f.position.z);
}
const c = new Matrix4().set(1,0,0,0, 0,0,-1,0, 0,1,0,0, 0,0,0,1);
describe('MVR coordinate conversion against independent Three.js matrices', () => {
  it('converts signed metres to millimetres and retains right handed Z-up axes', () => {
    expect(mvrTransform(frame(1.25,-2.5,3.75))).toEqual([[1,-0,0],[0,1,0],[0,-0,1],[1250,-3750,-2500]]);
    expect(mvrTransform(frame(.3048,6.096,-1.2192))[3]).toEqual([304.8,1219.2,6096]);
  });
  it.each([[90,0,0],[0,90,0],[0,0,90],[-20,35,179],[89.999,-90,35]])('retains orientation %j rather than identity', (rx,ry,rz) => {
    const f=frame(-2,3,4,rx,ry,rz), p=frame(4,-5,6,-27,51,13);
    const expected=c.clone().multiply(matrix(p).invert()).multiply(matrix(f)).multiply(c.clone().invert());
    const actual=mvrTransform(f,p);
    actual.forEach((row,i)=>row.forEach((value,j)=>expect(value).toBeCloseTo(expected.elements[i*4+j]*(i===3?1000:1),8)));
    const [u,v,w]=actual.map(row=>new Vector3(...row as [number,number,number]));
    expect(u.dot(v.clone().cross(w))).toBeCloseTo(1,9);
  });
});
describe('MVR rig packaging and validation', () => {
  it('retains an explicit empty child list for a logical position independent of fixture parentage', () => {
    const scene = rigs.find(r => r.id === 'architectural')!.scene as Scene;
    const xml = generalSceneDescription(scene);
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    const group = Array.from(document.getElementsByTagName('GroupObject')).find(node => node.getAttribute('name') === 'Logical facade position')!;
    expect(group).toBeTruthy();
    expect(group.getElementsByTagName('Matrix')).toHaveLength(1);
    const childLists = group.getElementsByTagName('ChildList');
    expect(childLists).toHaveLength(1);
    expect(Array.from(childLists[0].childNodes).filter(node => node.nodeType === 1)).toHaveLength(0);
    expect(xml).toContain(`id="logical-position" kind="lighting_position" provenance="exact"`);
    expect(xml).toContain('<Warning>');
  });
  it.each(rigs.map(r=>[r.id,r.scene] as const))('exports representative %s hierarchy, exact source positions and profile references', (_id,scene) => {
    const s=scene as Scene, files=unzipSync(rigMvr(s));
    const xml=strFromU8(files['GeneralSceneDescription.xml']);
    expect(xml).toContain('<GroupObject'); expect(xml).toContain('<ChildList><Fixture');
    expect(xml).toContain('sourceProvenance="visual only"');
    expect(xml).toContain('provenance="exact"'); expect(xml).toContain('provenance="visual only"');
    expect(xml).toContain('Rig &amp; house &lt;');
    for(const f of s.objects.filter(o=>o.kind==='fixture')) {
      const name=gdtfFileName(f.params.type as any, f.params.beamAngle as number);
      expect(files[name]).toBeTruthy();
      const description=strFromU8(unzipSync(files[name])['description.xml']);
      expect(description).toContain(`BeamAngle="${f.params.beamAngle}"`);
      expect(description).toContain(`DMXMode Name="${f.params.mode}"`);
    }
    expect(Object.keys(files).filter(n=>n.endsWith('.gdtf'))).toHaveLength(3);
    expect(xml).toContain('<FixtureIDNumeric>3</FixtureIDNumeric>'); expect(xml).toContain('<Address break="0">513</Address>');
  });
  it('keeps identities stable through reordering, renaming and edits', () => {
    const s=source(), a=generalSceneDescription(s);
    s.objects.reverse();s.objects.forEach(o=>{o.name+=' renamed';o.position.x+=1;});
    const ids=(xml:string)=>Array.from(xml.matchAll(/uuid="([^"]+)"/g),m=>m[1]).sort();
    expect(ids(generalSceneDescription(s))).toEqual(ids(a));
  });
  it('omits hidden fixtures and retains explicit warnings', () => {
    const s=source();s.objects.find(o=>o.id==='fixture-0')!.visible=false;
    expect(generalSceneDescription(s)).not.toContain('name="theatre profile 1"');
    expect(mvrWarnings(s).join(' ')).toContain('Hidden fixtures');
  });
  it('rejects local millimetre overflow even when each world transform is finite', () => {
    const s = source(), rig = s.objects.find(o => o.id === 'rig')!, bar = s.objects.find(o => o.id === 'bar')!;
    rig.position.x = -1e305; bar.position.x = 1e305;
    rig.rotation = { x: 0, y: 0, z: 0 };
    expect(Number.isFinite(rig.position.x * 1000)).toBe(true);
    expect(Number.isFinite(bar.position.x * 1000)).toBe(true);
    expect(() => rigMvr(s)).toThrow('MVR non-finite local transform: bar');
  });
  it.each(['definition','nan','xml','cycle','missing','duplicate-channel','overlap','cross-universe','focus-overflow','bar-reference','duplicate-id','bad-bar-parent'])('rejects malformed %s before archive output', (kind) => {
    const s=source(), f=s.objects.find(o=>o.id==='fixture-0')!, mover=s.objects.find(o=>o.id==='fixture-1')!;
    if(kind==='definition')f.params.type='invalid';
    if(kind==='nan')f.rotation.x=NaN;
    if(kind==='xml')f.name='bad\u0000name';
    if(kind==='cycle')s.objects[0].parentId='bar';
    if(kind==='missing')f.parentId='missing';
    if(kind==='duplicate-channel')mover.params.channel=f.params.channel;
    if(kind==='overlap')mover.params.address=1;
    if(kind==='cross-universe')mover.params.address=511;
    if(kind==='focus-overflow')f.params.focus={x:Number.MAX_VALUE,y:0,z:0};
    if(kind==='bar-reference')f.params.positionId='rig';
    if(kind==='duplicate-id')s.objects.push(structuredClone(f));
    if(kind==='bad-bar-parent') {s.objects.find(o=>o.id==='bar')!.params={};f.params.positionId=null;}
    expect(()=>inspectRig(s)).toThrow(/MVR/);expect(()=>rigMvr(s)).toThrow(/MVR/);
  });
});

describe('MVR package planning integration', () => {
  it('shows generic profile and provenance warnings in the package plan', async () => {
    const { planPackage } = await import('../services/export/manifest');
    const plan=planPackage(source(),'stage',{});
    expect(plan.files.find(f=>f.path==='stage/rig.mvr')?.fidelity).toBe('visual_only');
    expect(plan.warnings.join(' ')).toContain('manufacturer-verified');
    expect(plan.warnings.join(' ')).toContain('UserData may be discarded');
  });
  it('returns a useful 400 for an ambiguous patch without creating an export job', async () => {
    const { resetDatabase, requestAs, json } = await import('./helpers');
    const { sceneFor, input, ops } = await import('./lens-helpers');
    const { env } = await import('cloudflare:test');
    await resetDatabase();
    const { user, scene }=await sceneFor('mvr-bad-patch@example.test','stage');
    const params={...source().objects.find(o=>o.kind==='fixture')!.params, positionId:null};
    const response=await ops(user,scene,[{type:'add',object:input('one',{kind:'fixture',params})},{type:'add',object:input('two',{kind:'fixture',params:{...params,address:10}})}]);
    expect(response.status).toBe(200);
    for(const suffix of ['/plan','']) {
      const result=await requestAs(user,`/api/scenes/${scene.id}/exports${suffix}`,json('POST',{kind:'stage'}));
      expect(result.status).toBe(400);expect(await result.json()).toMatchObject({error:'MVR duplicate fixture channel: 1'});
    }
    expect(await env.DB.prepare('SELECT count(*) AS n FROM export_packages').first('n')).toBe(0);
  });
});

it('places the ground-plan symbol at the same stored position as the MVR', () => {
  const s=source(), f=s.objects.find(o=>o.id==='fixture-0')!;
  f.position={x:9.25,y:6,z:-3.75};
  const channel=stagePlanShapes(s).find(shape=>shape.type==='text' && shape.text==='1');
  expect(channel?.type).toBe('text');
  if(channel?.type==='text') {expect(channel.at.x).toBeCloseTo(9.1,10);expect(channel.at.y).toBeCloseTo(3.95,10);}
});

it('keeps a finite orthonormal beam alignment when focus is parallel to the bar', () => {
 const s=source(), f=s.objects.find(o=>o.kind==='fixture')!, bar=s.objects.find(o=>o.id==='bar')!;
 bar.rotation.y=90;f.position={x:0,y:5,z:0};f.params.focus={x:0,y:5,z:-4};
 const alignment=beamAlignment(f,bar);
 expect(Math.hypot(...alignment.direction)).toBeCloseTo(1,9);
 expect(Math.hypot(...alignment.up)).toBeCloseTo(1,9);
 expect(alignment.direction.reduce((sum,v,i)=>sum+v*alignment.up[i],0)).toBeCloseTo(0,9);
});

describe('flat rig MVR option (#144)', () => {
  type Node = { tag: string; uuid: string; world: Matrix4; parentTag: string };
  // Compose a document's matrices per the MVR spec (child local to parent),
  // in metres, independently of the writer.
  // The minimal shape of an @xmldom node that this test reads.
  type El = { tagName?: string; childNodes: ArrayLike<El>; textContent: string | null; getAttribute(name: string): string | null };
  const kids = (el: El) => Array.from(el.childNodes);
  function nodes(xml: string) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const out: Node[] = [];
    const local = (el: El) => {
      const m = kids(el).find((n) => n.tagName === 'Matrix')!;
      const [u, v, w, o] = m.textContent!.match(/\{[^}]*\}/g)!.map((t: string) => t.slice(1, -1).split(',').map(Number));
      return new Matrix4().set(u[0], v[0], w[0], o[0] / 1000, u[1], v[1], w[1], o[1] / 1000, u[2], v[2], w[2], o[2] / 1000, 0, 0, 0, 1);
    };
    const walk = (el: El, parent: Matrix4, parentTag: string) => {
      for (const c of kids(el)) {
        if (c.tagName === 'Fixture' || c.tagName === 'GroupObject' || c.tagName === 'FocusPoint') {
          const world = parent.clone().multiply(local(c));
          out.push({ tag: c.tagName, uuid: c.getAttribute('uuid')!, world, parentTag });
          const list = kids(c).find((n) => n.tagName === 'ChildList');
          if (list) walk(list, world, c.tagName);
        } else if (c.tagName === 'ChildList' || c.tagName === 'Layers' || c.tagName === 'Layer') walk(c, parent, c.tagName === 'ChildList' ? parentTag : c.tagName);
      }
    };
    // The root's own <Scene>, not the UserData <Scene> record.
    const root = kids(doc.documentElement as unknown as El).find((n) => n.tagName === 'Scene')!;
    walk(root, new Matrix4(), 'Scene');
    return out;
  }
  const xmlOf = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['GeneralSceneDescription.xml']);

  it.each(rigs.map((r) => [r.id, r.scene] as const))('%s: flat keeps every world pose, UUID and patch, without nesting', (_id, raw) => {
    const scene = raw as Scene;
    const nested = xmlOf(rigMvr(scene)), flat = xmlOf(rigMvr(scene, { hierarchy: 'flat' }));
    // The default is unchanged, and explicit nested is the default.
    expect(xmlOf(rigMvr(scene, { hierarchy: 'nested' }))).toBe(nested);
    expect(flat).not.toBe(nested);
    const a = nodes(nested), b = nodes(flat);
    const fixtures = (n: Node[]) => n.filter((x) => x.tag === 'Fixture');
    // Nested really nests these rigs; flat puts every fixture at the layer root.
    expect(fixtures(a).some((x) => x.parentTag === 'GroupObject')).toBe(true);
    expect(fixtures(b).every((x) => x.parentTag === 'Layer')).toBe(true);
    expect(b.filter((x) => x.tag === 'FocusPoint').every((x) => x.parentTag === 'Layer')).toBe(true);
    // Same fixtures and focus points, with the same world matrices.
    for (const tag of ['Fixture', 'FocusPoint']) {
      const pick = (n: Node[]) => new Map(n.filter((x) => x.tag === tag).map((x) => [x.uuid, x.world]));
      const wa = pick(a), wb = pick(b);
      expect([...wb.keys()].sort()).toEqual([...wa.keys()].sort());
      // The file prints basis vectors to 9 decimals; composition adds ~1e-9.
      for (const [uuid, m] of wa) wb.get(uuid)!.elements.forEach((v, i) => expect(v).toBeCloseTo(m.elements[i], 7));
    }
    // And each fixture's world pose is the scene's, mapped Y-up → Z-up.
    const doc = new DOMParser().parseFromString(flat, 'application/xml');
    const ids = new Map(Array.from(doc.getElementsByTagName('SourceObject')).map((e) => [e.getAttribute('uuid'), e.getAttribute('id')]));
    for (const f of fixtures(b)) {
      const o = scene.objects.find((x) => x.id === ids.get(f.uuid))!;
      const expected = c.clone().multiply(matrix(frame(o.position.x, o.position.y, o.position.z, o.rotation.x, o.rotation.y, o.rotation.z))).multiply(c.clone().invert());
      f.world.elements.forEach((v, i) => expect(v).toBeCloseTo(expected.elements[i], 6));
    }
    // Patch, profile references and modes are identical.
    const patch = (xml: string) => [...xml.matchAll(/<Fixture name="([^"]*)"[\s\S]*?<GDTFSpec>([^<]*)<\/GDTFSpec><GDTFMode>([^<]*)<\/GDTFMode>[\s\S]*?<Address break="0">(\d+)<\/Address>/g)].map((m) => m.slice(1).join('|')).sort();
    expect(patch(flat)).toEqual(patch(nested));
  });

  it('writes exactly the files BlenderDMX 2.3.2 was recorded on (parent links removed)', () => {
    for (const r of rigs) {
      const scene = r.scene as Scene;
      const unparented = { ...scene, objects: scene.objects.map((o) => ({ ...o, parentId: null })) } as Scene;
      expect(xmlOf(rigMvr(scene, { hierarchy: 'flat' }))).toBe(xmlOf(rigMvr(unparented)));
    }
  });

  it('still rejects what a nested export rejects', () => {
    const scene = source();
    scene.objects = scene.objects.map((o) => (o.kind === 'fixture' ? { ...o, parentId: 'missing-truss' } : o));
    expect(() => rigMvr(scene)).toThrow(/missing parent/);
    expect(() => rigMvr(scene, { hierarchy: 'flat' })).toThrow(/missing parent/);
  });

  it('the stage package writes flat only when asked, and says so in the plan', async () => {
    const { contributor } = await import('../services/export/registry');
    await import('../services/export/contributors');
    const { optionWarnings } = await import('../services/export/options');
    const w = contributor('stage-mvr')!;
    const write = async (options?: Record<string, unknown>) => {
      const ctx = { options } as never;
      return xmlOf((await w.write('stage/rig.mvr', source(), await w.load!(ctx), ctx)) as Uint8Array);
    };
    expect(await write()).toBe(xmlOf(rigMvr(source())));
    expect(await write({ mvrHierarchy: 'flat' })).toBe(xmlOf(rigMvr(source(), { hierarchy: 'flat' })));
    expect(optionWarnings('stage', { mvrHierarchy: 'flat' }, source(), source()).join(' ')).toContain('Rig MVR is flat');
    expect(optionWarnings('stage', {}, source(), source()).join(' ')).not.toContain('Rig MVR is flat');
    const { resetDatabase, requestAs, json } = await import('./helpers');
    const { sceneFor } = await import('./lens-helpers');
    await resetDatabase();
    const { user, scene } = await sceneFor('mvr-flat-option@example.test', 'stage');
    const bad = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json('POST', { kind: 'stage', options: { mvrHierarchy: 'tree' } }));
    expect(bad.status).toBe(400);
  });
});

it('gives the same bytes for the same rig whenever it is written', () => {
  try {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
    const first = rigMvr(source());
    vi.setSystemTime(new Date('2026-12-09T11:30:00Z'));
    expect(Buffer.compare(Buffer.from(rigMvr(source())), Buffer.from(first))).toBe(0);
  } finally { vi.useRealTimers(); }
});
