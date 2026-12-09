import {analyzeExperience, type ExperienceScene} from './analysis';
import {SOURCE_MATERIAL_WARNING} from '../../materials';
// Quotes plus a leading apostrophe prevent spreadsheet formula execution.
const cell=(v:unknown)=>{let s=v===null||v===undefined?'':String(v);if(/^[\s]*[=+@-]/.test(s)&&typeof v!=='number')s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
const csv=(rows:unknown[][])=>rows.map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n';
export function experienceHandoff(raw:unknown,scene:ExperienceScene) {
  const a=analyzeExperience(raw,scene);
  const equipment=(kind:string)=>csv([['ID','Object ID','Item','Zone','Width (m)','Depth (m)','Height (m)','Material','Rated W (indicative)','Power source','Provenance','Notes'],...a.equipment.filter(e=>kind==='all'||(kind==='av'?['projection','led-screen','audio','av'].includes(e.kind):e.kind===kind)).map(e=>[e.id,e.objectId,e.name,e.zoneId,e.widthM,e.depthM,e.heightM,e.material,e.ratedWatts,e.powerSource,e.provenance,e.notes])]);
  return {
    'material-assignments.csv':csv([['Equipment ID','Object ID','Item','Equipment kind','Material key','Material name','Assignment','Provenance'],...a.equipment.map(e=>[e.id,e.objectId,e.name,e.kind,e.material,e.materialName,e.materialAssignment,e.provenance])]),
    'graphics.csv':equipment('graphics'),'av-equipment.csv':equipment('av'),'installation-components.csv':equipment('all'),
    'experience-zones.csv':csv([['ID','Name','Kind','Area (m2)','Object IDs','Geometry','Notes'],...a.zones.map(z=>[z.id,z.name,z.kind,z.areaM2,z.objectIds.join(';'),z.visualOnly?'visual only':'plan polygon',z.notes])]),
    'visitor-routes.csv':csv([['ID','Name','Distance (m)','Centreline clearance (m)','Centred corridor width (m)','Target width (m)','Assumed speed (m/s)','Assumed travel (s)'],...a.routes.map(r=>[r.id,r.name,r.lengthM,r.clearanceM,r.centredCorridorWidthM,r.targetWidthM,r.assumedSpeedMps,r.assumedTravelSeconds])]),
    'exhibition-layout.json':JSON.stringify({version:1,units:'m',grid:a.plan.grid,...(a.plan.venue?{venue:a.plan.venue}:{}),zones:a.zones,routes:a.routes,pointsOfInterest:a.plan.pointsOfInterest,sequence:a.sequence,indicativePower:a.indicativePower,notice:a.notice},null,2)+'\n',
    'README.txt':a.notice+'\n'+SOURCE_MATERIAL_WARNING+'\nNull power/duration/clearance means unknown, never zero. Travel and dwell times are explicit owner assumptions. Graphics sizes are scene-object bounding dimensions, not artwork bleed or print specifications. Equipment geometry/provenance is retained. Material assignments use existing part inheritance; ordinary authored children do not inherit. Palette names are source labels, not physical material specifications. One material row represents one registered equipment object; assembly/part rows are not purchasing quantities, cut areas or fabrication volumes.\n',
  };
}
