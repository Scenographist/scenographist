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

/** A left-hand hook: no turn makes it its own mirror image, so a file with the wrong hand shows here and nowhere else.
 * Seen from above the arm runs along +x and the foot points to +z; the pocket is open at the top. */
export const handedStepFixture:NativeStepInput={version:1,units:'m',frame:'right-handed-Y-up',id:'handed-hook',revision:4,name:'Left-hand hook',
  definitions:[{id:'hook-def',name:'Left-hand hook',recipe:{version:2,units:'m',id:'hook',revision:4,tolerance:1e-7,
    workplane:{origin:[0,0,0],u:[0,0,1],v:[1,0,0]},
    profile:{id:'outline',outer:[[0,0],[.4,0],[.4,1.6],[1,1.6],[1,2],[0,2],[0,0]],holes:[]},
    extrusion:{id:'depth',distance:.1},pockets:[{id:'pocket',loop:[[.1,.2],[.3,.2],[.3,.4],[.1,.4],[.1,.2]],depth:.03}]}}],
  nodes:[{id:'hook-root',name:'Hook root',parentId:null,definitionId:null,position:[0,0,0],rotation:[0,0,0]},
    {id:'hook-instance',name:'Left-hand hook',parentId:'hook-root',definitionId:'hook-def',position:[0,0,0],rotation:[0,0,0]}]};

/** Known non-box planar boundary and an analytic circle in an oblique frame. */
export const supplementalStepFixtures:NativeStepInput[]=[{
  version:1,units:'m',frame:'right-handed-Y-up',id:'planar-features',revision:2,name:'Notched panel',
  definitions:[{id:'notched-def',name:'Notched panel',recipe:{version:2,units:'m',id:'notched',revision:2,tolerance:1e-7,
    workplane:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},
    profile:{id:'outline',outer:[[0,0],[2,0],[2,.8],[1.5,.8],[1.5,1],[0,1],[0,0]],holes:[{id:'opening',loop:[[.3,.3],[.6,.3],[.6,.5],[.3,.5],[.3,.3]]}]},
    extrusion:{id:'depth',distance:.1},pockets:[{id:'pocket',loop:[[.9,.2],[1.3,.2],[1.3,.5],[.9,.5],[.9,.2]],depth:.05}]}}],
  nodes:[{id:'planar-root',name:'Planar root',parentId:null,definitionId:null,position:[0,0,0],rotation:[0,0,0]},
    {id:'notched-instance',name:'Notched panel',parentId:'planar-root',definitionId:'notched-def',position:[0,0,0],rotation:[0,0,0]}],
},{version:1,units:'m',frame:'right-handed-Y-up',id:'oblique-cylinder',revision:3,name:'Oblique cylinder',
  definitions:[{id:'cylinder-def',name:'Oblique cylinder',recipe:{version:3,units:'m',id:'cylinder',revision:3,kind:'cylinder',radius:.12,height:.3,tolerance:1e-7,chordError:.001,maximumSegments:4096,
    workplane:{origin:[.2,.3,.4],u:[.8,.6,0],v:[-.36,.48,.8]}}}],
  nodes:[{id:'cylinder-root',name:'Cylinder root',parentId:null,definitionId:null,position:[0,0,0],rotation:[0,0,0]},
    {id:'cylinder-instance',name:'Cylinder',parentId:'cylinder-root',definitionId:'cylinder-def',position:[0,0,0],rotation:[0,0,0]}],
}];
