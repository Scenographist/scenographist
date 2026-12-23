import { describe, expect, it } from 'vitest';
import { nativeArtifacts } from '../../shared/native/glb';
import { glbJson, glbParts } from '../../shared/glb-parts';
describe('native starter producer in the Worker runtime', () => {
  it('compiles and hashes a complete frame without bindings, uploads or external calls', async () => {
    const input = {version:1,units:'m',id:'entry',revision:0,name:'Entry',kind:'frame',width:3,height:2,depth:.1,openingWidth:2,openingHeight:1.5};
    const a = await nativeArtifacts(input), b = await nativeArtifacts(input);
    expect(a.volumeM3).toBeCloseTo(.3,12); expect(a.meshSha256).toBe(b.meshSha256);
    expect(a.recipeSha256).toBe(b.recipeSha256); expect(a.meshSha256).not.toBe(a.recipeSha256);
    expect(glbParts(glbJson(a.bytes))).toHaveLength(4);
  });
});
