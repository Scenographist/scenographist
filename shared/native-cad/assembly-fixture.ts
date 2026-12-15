/** Synthetic reference rig, never a released take. */
import type {NativeStepInput} from '../../worker/services/export/native-step';
export const assemblyFixture:NativeStepInput={version:1,units:'m',frame:'right-handed-Y-up',id:'native-rig',revision:7,name:'Native rig',
  definitions:[{id:'base-def',name:'Base',recipe:{version:2,units:'m',id:'base',revision:4,tolerance:1e-7,workplane:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},profile:{id:'base-profile',outer:[[-.3,-.15],[.3,-.15],[.3,.15],[-.3,.15],[-.3,-.15]],holes:[]},extrusion:{id:'base-depth',distance:.1},pockets:[]}},
    {id:'panel-def',name:'Panel',recipe:{version:3,units:'m',id:'panel',revision:9,kind:'plate-bore',tolerance:1e-7,chordError:.001,maximumSegments:4096,workplane:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},width:.5,height:.4,thickness:.02,bore:{id:'offset-bore',center:[.05,0],radius:.1}}}],
  nodes:[{id:'rig',name:'Rig',parentId:null,definitionId:null,position:[0,0,0],rotation:[0,0,0]},
    {id:'base-instance',name:'Base',parentId:'rig',definitionId:'base-def',position:[-1,.2,2],rotation:[0,0,0]},
    {id:'panel-a',name:'Panel',parentId:'rig',definitionId:'panel-def',position:[1,2,3],rotation:[15,25,35]},
    {id:'rotated-group',name:'Rotated group',parentId:'rig',definitionId:null,position:[10,0,5],rotation:[0,90,0]},
    {id:'panel-b',name:'Panel',parentId:'rotated-group',definitionId:'panel-def',position:[.25,.75,1.5],rotation:[20,30,40]}]};
