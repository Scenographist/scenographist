import { expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { unzipSync, strFromU8 } from 'fflate';
import type { Scene } from '../../shared/scene';
import { defaultArchSettings } from '../../shared/lens/arch/schema';
import { obj } from './lens-helpers';
import { filmPlanShapes, stageSectionShapes, shotListRows } from '../../shared/export/plans';
import { rigMvr } from '../../shared/export/mvr';
import { camerasUsda } from '../../shared/export/usd';
import { writeLayoutGlb } from '../services/export/glb';
import { writeDxf } from '../services/export/dxf';
import { writeIfc } from '../services/export/ifc';
import { writeLayoutUsda } from '../services/export/usda';
import { scheduleCsv, scheduleRows } from '../../shared/lens/arch/schedule';
import { dimensionLabels, drawingPdf } from '../services/buildsheet/drawing';
import { TEMPLATES } from '../services/buildsheet/templates';
import { stepFile } from '../services/buildsheet/step';
import { cutListCsv } from '../services/buildsheet/csv';

const platform = obj('p',{kind:'platform',params:{deckThickness:.0185},size:{width:2,depth:3,height:1},position:{x:0,y:.5,z:0}});
const camera = obj('cam',{kind:'camera',position:{x:0,y:1.6,z:6},params:{sensorFormat:'Full frame',sensorWidth:36,sensorHeight:24,focalLength:50,focusDistance:7,aperture:2.8,aspect:'16:9'}});
const fixture = obj('f',{kind:'fixture',position:{x:3,y:4,z:0},params:{type:'profile',mode:'Dimmer',channel:1,universe:1,address:1,colour:'#ffffff',purpose:'Key',positionId:null,offset:0,focus:{x:0,y:0,z:0},beamAngle:26}});
const metric:Scene={id:'s',projectId:'p',title:'Unit handoff',discipline:'film',revision:1,settings:{'lens-arch':defaultArchSettings},bounds:{width:24,depth:18,height:12},objects:[platform,camera,fixture]};
const imperial:Scene={...structuredClone(metric),settings:{'lens-arch':{...defaultArchSettings,units:'imperial'}}};
const timestamp='2026-12-08T00:00:00Z';

it('keeps professional exchange geometry and declared units independent of display preferences', () => {
  const original=structuredClone(metric);
  for(const writer of [writeLayoutGlb,writeDxf,writeLayoutUsda,camerasUsda,(s:Scene)=>writeIfc(s,timestamp)]) expect(writer(imperial)).toEqual(writer(metric));
  const mvr=(s:Scene)=>{
    let n=0;
    return unzipSync(rigMvr(s,{uuid:()=>`00000000-0000-4000-8000-${String(++n).padStart(12,'0')}`}));
  };
  const a=mvr(metric),b=mvr(imperial);
  expect(strFromU8(a['GeneralSceneDescription.xml'])).toBe(strFromU8(b['GeneralSceneDescription.xml']));
  expect(writeDxf(imperial)).toContain('$INSUNITS\n70\n6');
  expect(camerasUsda(imperial)).toContain('metersPerUnit = 0.01');
  expect(writeIfc(imperial,timestamp)).toContain('.CUBIC_METRE.');
  expect(scheduleCsv(scheduleRows(imperial.objects))).toBe(scheduleCsv(scheduleRows(metric.objects)));
  const result=TEMPLATES.platform(platform);
  const step=stepFile({name:'Platform',primitives:result.primitives,timestamp});
  expect(step).toContain('.MILLI.,.METRE.');
  const csv=cutListCsv({sceneTitle:'Rig',pieceName:'Platform',fidelity:'exact',parts:result.parts,dimensions:result.dimensions.map(d=>({...d,checked:true}))});
  expect(csv).toContain('Lengths in mm');expect(csv).toContain('Thickness (mm)');
  expect(metric).toEqual(original);expect(imperial.objects).toEqual(metric.objects);
});

it('changes human drawing labels while retaining identical plan geometry and optical millimetres', () => {
  const m=filmPlanShapes(metric),i=filmPlanShapes(imperial);
  expect(i.filter(s=>s.type==='poly')).toEqual(m.filter(s=>s.type==='poly'));
  expect(i.some(s=>s.type==='text' && s.text.includes(`h 5' 3"`))).toBe(true);
  expect(i.some(s=>s.type==='text' && s.text.includes('50mm'))).toBe(true);
  expect(stageSectionShapes(imperial).some(s=>s.type==='text' && s.text.includes(`3' 3 3/8"`))).toBe(true);
  const shots=[{id:'shot',number:1,cameraId:'cam',size:'MS',lens:50,cameraHeight:1.6,movement:'static',notes:'',thumbnail:null,dolly:null}];
  expect(shotListRows({...imperial,settings:{...imperial.settings,'lens-film':{shots}}})[0].slice(2,4)).toEqual(['50 mm',`5' 3"`]);
});

it('carries the display preference into human build-sheet labels and PDF without altering template dimensions', async () => {
  const result=TEMPLATES.platform(platform);
  const sheet:any={...result,state:'ready',scene:{id:'s',title:'Rig'},piece:{name:'Platform',dateDrawn:'2026-12-08',fidelity:'exact'},takeName:null,scale:'1:20',uncheckedCount:result.dimensions.length,dimensions:result.dimensions.map(d=>({...d,checked:false}))};
  const before=structuredClone(sheet);
  expect(dimensionLabels(sheet).overall_width).toBe('2000 mm *');
  const converted={...sheet,displayUnits:'imperial'};
  expect(dimensionLabels(converted).overall_width).toBe(`6' 6 47/64" *`);
  const pdf=await PDFDocument.load(await drawingPdf(converted));
  expect(pdf.getPageCount()).toBe(3);expect(pdf.getSubject()).toContain('EXACT');expect(pdf.getSubject()).toContain('feet & inches');
  expect(sheet).toEqual(before);
});

it('does not erase sub-millimetre schedule dimensions with decimal-place rounding', () => {
  const tiny=obj('tiny',{size:{width:1e-6,depth:.5,height:1}});
  expect(scheduleCsv(scheduleRows([tiny]))).toContain('0.000001,0.500,1.000');
});
