import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { plyPointCount, spzPointCount, splatPointCount, storedPointCount } from "../services/splatHeader";
import { json, registerUser, requestAs, resetDatabase } from "./helpers";
import { createScene, getScene } from "./scene-fixtures";
import { worldLoad, PHONE_POINT_BUDGET } from "../../shared/world";

it("refuses truncated, zero-count and unsupported splat headers", async () => {
  expect(plyPointCount(strToU8('ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nend_header\n'))).toBeNull();
  expect(plyPointCount(strToU8('ply\nelement vertex 1\n'))).toBeNull();
  const raw=new Uint8Array(16), view=new DataView(raw.buffer);
  view.setUint32(0,0x5053474e,true);view.setUint32(4,2,true);view.setUint32(8,10,true);raw[13]=12;
  expect(await spzPointCount(raw)).toBe(10);
  expect(await spzPointCount(raw.subarray(0,12))).toBeNull();
  view.setUint32(4,99,true);expect(await spzPointCount(raw)).toBeNull();
  view.setUint32(4,2,true);view.setUint32(8,0,true);expect(await spzPointCount(raw)).toBeNull();
  expect(await splatPointCount(raw,'splat',0)).toBeNull();
  expect(await splatPointCount(raw,'ksplat',100)).toBeNull();
});

function sog(version=2,count=10) {
  const names=['means_l.webp','means_u.webp','scales.webp','quats.webp','sh0.webp'];
  const meta={version,count,means:{files:names.slice(0,2)},scales:{files:[names[2]]},quats:{files:[names[3]]},sh0:{files:[names[4]]}};
  return zipSync({'meta.json':strToU8(JSON.stringify(meta)),...Object.fromEntries(names.map(n=>[n,new Uint8Array(8)]))});
}
it("reads only bounded SOG v2 metadata and rejects unsupported or incomplete archives",async()=>{
  const key='users/header/worlds/scans/a.sog';
  for(const [bytes,expected] of [[sog(),10],[sog(3),null],[sog(2,0),null],[new Uint8Array(100),null],[sog().subarray(0,50),null]] as const){
    await env.BUCKET.put(key,bytes);expect(await storedPointCount(env,key)).toBe(expected);
  }
  const oversized=zipSync({'meta.json':strToU8(' '.repeat(65537))});
  await env.BUCKET.put(key,oversized);expect(await storedPointCount(env,key)).toBeNull();
});

it("never registers malformed stored scans using a fabricated client count",async()=>{
  await resetDatabase();const user=await registerUser('invalid-scan@example.test'),scene=await createScene(user);
  const key=`users/${user.id}/worlds/scans/bad.spz`;await env.BUCKET.put(key,new Uint8Array(100));
  const response=await requestAs(user,`/api/scenes/${scene.id}/worlds/scans`,json('POST',{key,pointCount:10}));
  expect(response.status).toBe(400);expect(await response.text()).toContain('Invalid or unsupported splat header');
  expect((await getScene(user,scene.id)).objects).toHaveLength(0);
});

it("does not load unknown-count worlds on the provisional phone layout",()=>{
  expect(worldLoad(null,'phone','draft')).toMatchObject({mode:'not-loaded',budget:PHONE_POINT_BUDGET});
  expect(worldLoad(null,'desktop','draft').mode).toBe('full');
  expect(worldLoad(PHONE_POINT_BUDGET,'phone','draft').mode).toBe('full');
});

it("serves byte ranges and returns 416 for unsatisfiable ranges without a server error",async()=>{
  await resetDatabase();const user=await registerUser('range-scan@example.test');
  const key=`users/${user.id}/worlds/scans/range.splat`;await env.BUCKET.put(key,Uint8Array.from({length:64},(_,i)=>i));
  for(const [range,start,end] of [['bytes=0-15',0,15],['bytes=60-',60,63],['bytes=-4',60,63]] as const){
    const response=await requestAs(user,`/api/assets/${key}`,{headers:{Range:range}});
    expect(response.status).toBe(206);expect(response.headers.get('Content-Range')).toBe(`bytes ${start}-${end}/64`);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(Array.from({length:end-start+1},(_,i)=>i+start));
  }
  for(const headers of ([{Range:'bytes=0-1,4-5'},{Range:'bytes=0-1','If-Range':'"old-etag"'}] as Record<string,string>[])) {
    const full=await requestAs(user,`/api/assets/${key}`,{headers});expect(full.status).toBe(200);expect((await full.arrayBuffer()).byteLength).toBe(64);
  }
  const response=await requestAs(user,`/api/assets/${key}`,{headers:{Range:'bytes=100-200'}});
  expect(response.status).toBe(416);expect(response.headers.get('Content-Range')).toBe('bytes */64');
});


it("requires Gaussian fields to belong to the PLY vertex element", () => {
  const fields = 'property float x\nproperty float y\nproperty float z\nproperty float opacity\nproperty float scale_0\nproperty float scale_1\nproperty float scale_2\nproperty float rot_0\nproperty float rot_1\nproperty float rot_2\nproperty float rot_3\nproperty float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\n';
  const valid = `ply\nformat ascii 1.0\nelement vertex 10\n${fields}end_header\n`;
  expect(plyPointCount(strToU8(valid))).toBe(10);
  expect(plyPointCount(strToU8(valid.replace('element vertex 10', 'element vertex 10  ')))).toBe(10);
  expect(plyPointCount(strToU8(valid.replace('property float opacity', 'element unrelated 10\nproperty float opacity')))).toBeNull();
  expect(plyPointCount(strToU8(valid.replace('property float opacity', 'element  unrelated\t10\nproperty float opacity')))).toBeNull();
  expect(plyPointCount(strToU8(valid.replace('property float opacity', 'element unrelated nope\nproperty float opacity')))).toBeNull();
  expect(plyPointCount(strToU8(valid.replace('element vertex 10', 'comment end_header is below\nelement vertex 10')))).toBe(10);
});

it("rejects duplicate PLY vertex declarations even if the first has zero points", () => {
  const header = 'ply\nformat ascii 1.0\nelement vertex 0\nelement vertex 10\nproperty uint packed_position\nproperty uint packed_rotation\nproperty uint packed_scale\nproperty uint packed_color\nend_header\n';
  expect(plyPointCount(strToU8(header))).toBeNull();
});
