/** Synthetic numeric witnesses, never measured venue/provider output. */
import { avEvidenceHandoff } from '../shared/lens/experience/av-scene';
import { avScene, avSetup } from '../tests/fixtures/experience/av';
const cases = ['known', 'missing', 'generated', 'rolled', 'changed'].map(id => {
  const scene = avScene(), setup = avSetup(scene);
  if (id === 'missing') setup.input.lensThrowRatio = { state: 'missing' };
  if (id === 'generated') scene.objects[0].provenance = 'visual only';
  if (id === 'rolled') {
    scene.objects[0].rotation.z = 90;
    if (setup.input.screenPlacement.state !== 'missing') setup.input.screenPlacement.value.rotationDegrees.z = 90;
  }
  if (id === 'changed') scene.objects[0].size.width = 5;
  return { id, report: avEvidenceHandoff(scene, setup) };
});
process.stdout.write(JSON.stringify({ mode: 'authored offline fixtures', providerCalls: 0, cases }, null, 2) + '\n');
