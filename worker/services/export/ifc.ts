/**
 * Hand-written IFC4 (ISO 10303-21 STEP text) writer. Every drawn object is an
 * IfcBuildingElementProxy whose body is an extruded rectangle at its measured
 * size and position in metres. A generated object is written as such a box,
 * named with "(visual only)" and carrying Pset_ScenographistProvenance; its
 * mesh is never written into the file.
 */
import { surfaceMaterial } from "../../../shared/materials";
import type { Scene } from "../../../shared/scene";
import { apply, drawnObjects, num, rotationMatrix, toZUp, type Vec3 } from "./geometry";

const GUID_CHARS =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";

/** Deterministic 22-character IFC GlobalId from a string. */
export function ifcGuid(seed: string): string {
  // FNV-1a over the seed, stretched to 128 bits, then IFC base64.
  const bytes = new Uint8Array(16);
  let h = 0x811c9dc5;
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i) + round;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    new DataView(bytes.buffer).setUint32(round * 4, h);
  }
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  for (let i = 0; i < 22; i++) {
    out = GUID_CHARS[Number(n & 63n)] + out;
    n >>= 6n;
  }
  // The first character encodes only the top two bits.
  return GUID_CHARS[GUID_CHARS.indexOf(out[0]) & 3] + out.slice(1);
}

function str(s: string) {
  // STEP strings: apostrophes doubled; non-ASCII as \X2\ hex escapes.
  let out = "";
  for (const ch of s.replace(/'/g, "''")) {
    const c = ch.codePointAt(0)!;
    if (c >= 32 && c < 127) out += ch === "\\" ? "\\\\" : ch;
    else if (c <= 0xffff) out += `\\X2\\${c.toString(16).toUpperCase().padStart(4, "0")}\\X0\\`;
    else out += `\\X4\\${c.toString(16).toUpperCase().padStart(8, "0")}\\X0\\`;
  }
  return `'${out}'`;
}

const real = (v: number) => {
  const s = num(v, 6);
  return s.includes(".") ? s : `${s}.`;
};
const pt = (v: Vec3) => `(${v.map(real).join(",")})`;

export function writeIfc(scene: Scene, timestamp = new Date().toISOString()): string {
  const lines: string[] = [];
  let next = 1;
  const add = (entity: string) => {
    const id = next++;
    lines.push(`#${id}=${entity};`);
    return `#${id}`;
  };
  const guid = (s: string) => str(ifcGuid(`${scene.id}:${s}`));

  const person = add("IFCPERSON($,$,'Scenographist',$,$,$,$,$)");
  const org = add("IFCORGANIZATION($,'Scenographist',$,$,$)");
  const personOrg = add(`IFCPERSONANDORGANIZATION(${person},${org},$)`);
  const app = add(`IFCAPPLICATION(${org},'1','Scenographist','scenographist')`);
  const owner = add(`IFCOWNERHISTORY(${personOrg},${app},$,.NOCHANGE.,$,$,$,${Math.floor(Date.parse(timestamp) / 1000)})`);
  const origin = add("IFCCARTESIANPOINT((0.,0.,0.))");
  const zAxis = add("IFCDIRECTION((0.,0.,1.))");
  const xAxis = add("IFCDIRECTION((1.,0.,0.))");
  const world = add(`IFCAXIS2PLACEMENT3D(${origin},${zAxis},${xAxis})`);
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${world},$)`);
  const body = add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${context},$,.MODEL_VIEW.,$)`);
  const length = add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)");
  const area = add("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)");
  const volume = add("IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)");
  const angle = add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)");
  const units = add(`IFCUNITASSIGNMENT((${length},${area},${volume},${angle}))`);
  const project = add(
    `IFCPROJECT(${guid("project")},${owner},${str(scene.title)},${str(`Scenographist scene ${scene.id}, revision ${scene.revision}`)},$,$,$,(${context}),${units})`,
  );
  const sitePlacement = add(`IFCLOCALPLACEMENT($,${world})`);
  const site = add(`IFCSITE(${guid("site")},${owner},'Site',$,$,${sitePlacement},$,$,.ELEMENT.,$,$,$,$,$)`);
  const buildingPlacement = add(`IFCLOCALPLACEMENT(${sitePlacement},${world})`);
  const building = add(`IFCBUILDING(${guid("building")},${owner},${str(scene.title)},$,$,${buildingPlacement},$,$,.ELEMENT.,$,$,$)`);
  const storeyPlacement = add(`IFCLOCALPLACEMENT(${buildingPlacement},${world})`);
  const storey = add(`IFCBUILDINGSTOREY(${guid("storey")},${owner},'Floor',$,$,${storeyPlacement},$,$,.ELEMENT.,0.)`);
  add(`IFCRELAGGREGATES(${guid("rel-project")},${owner},$,$,${project},(${site}))`);
  add(`IFCRELAGGREGATES(${guid("rel-site")},${owner},$,$,${site},(${building}))`);
  add(`IFCRELAGGREGATES(${guid("rel-building")},${owner},$,$,${building},(${storey}))`);

  const elements: string[] = [];
  const profileOrigin = add("IFCCARTESIANPOINT((0.,0.))");
  const profilePlacement = add(`IFCAXIS2PLACEMENT2D(${profileOrigin},$)`);
  for (const o of drawnObjects(scene)) {
    const m = rotationMatrix(o.rotation);
    // Local box axes in Z-up space: x = width, -z(scene) = depth, y(scene) = height.
    const axisZ = toZUp(apply(m, [0, 1, 0]));
    const axisX = toZUp(apply(m, [1, 0, 0]));
    const centre = toZUp([o.position.x, o.position.y, o.position.z]);
    const base: Vec3 = [0, 1, 2].map((i) => centre[i] - (axisZ[i] * o.size.height) / 2) as Vec3;
    const loc = add(`IFCCARTESIANPOINT(${pt(base)})`);
    const dz = add(`IFCDIRECTION(${pt(axisZ)})`);
    const dx = add(`IFCDIRECTION(${pt(axisX)})`);
    const placement = add(`IFCLOCALPLACEMENT(${storeyPlacement},${add(`IFCAXIS2PLACEMENT3D(${loc},${dz},${dx})`)})`);
    const profile = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${profilePlacement},${real(o.size.width)},${real(o.size.depth)})`);
    const solid = add(`IFCEXTRUDEDAREASOLID(${profile},${add(`IFCAXIS2PLACEMENT3D(${origin},$,$)`)},${zAxis},${real(o.size.height)})`);
    const shape = add(`IFCSHAPEREPRESENTATION(${body},'Body','SweptSolid',(${solid}))`);
    const definition = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape}))`);
    const visual = o.provenance !== "exact";
    const element = add(
      `IFCBUILDINGELEMENTPROXY(${guid(`object:${o.id}`)},${owner},${str(visual ? `${o.name} (visual only)` : o.name)},${str(o.role || o.kind)},${str(o.kind)},${placement},${definition},${str(o.id)},.NOTDEFINED.)`,
    );
    const material=surfaceMaterial(scene,o);
    const props = [
      ...(material ? [add(`IFCPROPERTYSINGLEVALUE('MaterialId',$,IFCIDENTIFIER(${str(material.id)}),$)`),add(`IFCPROPERTYSINGLEVALUE('MaterialName',$,IFCTEXT(${str(material.name)}),$)`)] : []),
      add(`IFCPROPERTYSINGLEVALUE('Provenance',$,IFCLABEL(${str(o.provenance)}),$)`),
      add(`IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL(${str(o.status)}),$)`),
      add(`IFCPROPERTYSINGLEVALUE('Group',$,IFCLABEL(${str(o.group)}),$)`),
      add(`IFCPROPERTYSINGLEVALUE('ScenographistId',$,IFCIDENTIFIER(${str(o.id)}),$)`),
    ];
    const pset = add(`IFCPROPERTYSET(${guid(`pset:${o.id}`)},${owner},'Pset_ScenographistProvenance',$,(${props.join(",")}))`);
    add(`IFCRELDEFINESBYPROPERTIES(${guid(`rel-pset:${o.id}`)},${owner},$,$,(${element}),${pset})`);
    elements.push(element);
  }
  if (elements.length)
    add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid("rel-storey")},${owner},$,$,(${elements.join(",")}),${storey})`);

  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME(${str(`${scene.title}.ifc`)},${str(timestamp.slice(0, 19))},('Scenographist'),('Scenographist'),'Scenographist export','Scenographist','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${lines.join("\n")}
ENDSEC;
END-ISO-10303-21;
`;
}
