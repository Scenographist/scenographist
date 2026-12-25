/** IFC4 layout handoff. Generic BIM proxies carry authored box or supported
 * swept profiles, named scene materials, source hierarchy and explicit fidelity.
 * Generated/unsupported geometry remains a labelled bounding-box proxy. */
import { surfaceMaterial } from "../../../shared/materials";
import { materialName, type Scene } from "../../../shared/scene";
import {
  apply,
  drawnObjects,
  num,
  rotationMatrix,
  toZUp,
  type Vec3,
} from "./geometry";
import { IfcValidationError, IFC_NOTICE, IFC_SITE_NOTICE, IFC_WALL_NOTICE } from "./ifc-geometry";
import { scheduleRows } from "../../../shared/lens/arch/schedule";
import { cutsOpenings, ifcBodies, ifcSiteSchema, type IfcOptions, type IfcSite } from "./ifc-site";

export const ifcNotice = ({ site, profile }: IfcOptions) =>
  site ? IFC_SITE_NOTICE : cutsOpenings(profile) ? IFC_WALL_NOTICE : IFC_NOTICE;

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
    else if (c <= 0xffff)
      out += `\\X2\\${c.toString(16).toUpperCase().padStart(4, "0")}\\X0\\`;
    else out += `\\X4\\${c.toString(16).toUpperCase().padStart(8, "0")}\\X0\\`;
  }
  return `'${out}'`;
}

const real = (v: number) => {
  const s = num(v, 12);
  return s.includes(".") ? s : `${s}.`;
};
const pt = (v: Vec3) => `(${v.map(real).join(",")})`;

/** Logical CSV records (header is record 1), source IDs and IFC identities. */
export function writeIfcScheduleMap(scene: Scene, profile?: number) {
  return JSON.stringify(
    {
      schemaVersion: 1,
      sceneId: scene.id,
      revision: scene.revision,
      units: "metres",
      notice: ifcNotice({ profile }),
      rows: scheduleRows(drawnObjects(scene)).map((row, index) => ({
        csvRecord: index + 2,
        key: row.key,
        item: row.item,
        quantity: row.quantity,
        objectIds: row.objectIds,
        ifcGlobalIds: row.objectIds.map((id) =>
          ifcGuid(`${scene.id}:object:${id}`),
        ),
        materialId: row.finish,
        materialName: materialName(scene, row.finish),
      })),
    },
    null,
    2,
  );
}

export function writeIfc(
  scene: Scene,
  timestamp = new Date().toISOString(),
  rawSite?: IfcSite,
  profile?: number,
): string {
  if (!Number.isFinite(Date.parse(timestamp)))
    throw new IfcValidationError("IFC timestamp must be valid");
  const siteDatum = rawSite === undefined ? null : ifcSiteSchema.parse(rawSite);
  const options = { site: siteDatum ?? undefined, profile };
  const { objects, geometries, openings, walls } = ifcBodies(scene, options);
  const schedules = new Map(
    scheduleRows(objects).flatMap((row) =>
      row.objectIds.map((id) => [id, row.key] as const),
    ),
  );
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
  const owner = add(
    `IFCOWNERHISTORY(${personOrg},${app},$,.NOCHANGE.,$,$,$,${Math.floor(Date.parse(timestamp) / 1000)})`,
  );
  const origin = add("IFCCARTESIANPOINT((0.,0.,0.))");
  const zAxis = add("IFCDIRECTION((0.,0.,1.))");
  const xAxis = add("IFCDIRECTION((1.,0.,0.))");
  const world = add(`IFCAXIS2PLACEMENT3D(${origin},${zAxis},${xAxis})`);
  const context = add(
    `IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-09,${world},$)`,
  );
  const body = add(
    `IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${context},$,.MODEL_VIEW.,$)`,
  );
  const length = add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)");
  if (siteDatum) {
    const crs = add(`IFCPROJECTEDCRS(${str(siteDatum.crs)},$,$,$,$,$,${length})`);
    const angleRadians = siteDatum.rotation_deg * Math.PI / 180;
    add(`IFCMAPCONVERSION(${context},${crs},${real(siteDatum.east_m)},${real(siteDatum.north_m)},${real(siteDatum.elevation_m)},${real(Math.cos(angleRadians))},${real(Math.sin(angleRadians))},${real(siteDatum.scale)})`);
  }
  const area = add("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)");
  const volume = add("IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)");
  const angle = add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)");
  const units = add(
    `IFCUNITASSIGNMENT((${length},${area},${volume},${angle}))`,
  );
  const project = add(
    `IFCPROJECT(${guid("project")},${owner},${str(scene.title)},${str(`Scenographist scene ${scene.id}, revision ${scene.revision}`)},$,$,$,(${context}),${units})`,
  );
  const sitePlacement = add(`IFCLOCALPLACEMENT($,${world})`);
  const site = add(
    `IFCSITE(${guid("site")},${owner},'Site',$,$,${sitePlacement},$,$,.ELEMENT.,$,$,$,$,$)`,
  );
  const buildingPlacement = add(`IFCLOCALPLACEMENT(${sitePlacement},${world})`);
  const building = add(
    `IFCBUILDING(${guid("building")},${owner},${str(scene.title)},$,$,${buildingPlacement},$,$,.ELEMENT.,$,$,$)`,
  );
  const storeyPlacement = add(
    `IFCLOCALPLACEMENT(${buildingPlacement},${world})`,
  );
  const storey = add(
    `IFCBUILDINGSTOREY(${guid("storey")},${owner},'Floor',$,$,${storeyPlacement},$,$,.ELEMENT.,0.)`,
  );
  add(
    `IFCRELAGGREGATES(${guid("rel-project")},${owner},$,$,${project},(${site}))`,
  );
  add(
    `IFCRELAGGREGATES(${guid("rel-site")},${owner},$,$,${site},(${building}))`,
  );
  add(
    `IFCRELAGGREGATES(${guid("rel-building")},${owner},$,$,${building},(${storey}))`,
  );

  const elements: string[] = [];
  const byId = new Map<string, string>();
  const materials = new Map<string, { entity: string; objects: string[] }>();
  const textProperty = (name: string, value: string) =>
    add(`IFCPROPERTYSINGLEVALUE(${str(name)},$,IFCTEXT(${str(value)}),$)`);
  const profileNormal = add("IFCDIRECTION((-1.,0.,0.))"),
    profileDepth = add("IFCDIRECTION((0.,-1.,0.))");
  const profileOrigin = add("IFCCARTESIANPOINT((0.,0.))");
  const profilePlacement = add(`IFCAXIS2PLACEMENT2D(${profileOrigin},$)`);
  for (const o of objects) {
    const m = rotationMatrix(o.rotation);
    // Local box axes in Z-up space: x = width, -z(scene) = depth, y(scene) = height.
    const axisZ = toZUp(apply(m, [0, 1, 0]));
    const axisX = toZUp(apply(m, [1, 0, 0]));
    const centre = toZUp([o.position.x, o.position.y, o.position.z]);
    const base: Vec3 = [0, 1, 2].map(
      (i) => centre[i] - (axisZ[i] * o.size.height) / 2,
    ) as Vec3;
    const loc = add(`IFCCARTESIANPOINT(${pt(base)})`);
    const dz = add(`IFCDIRECTION(${pt(axisZ)})`);
    const dx = add(`IFCDIRECTION(${pt(axisX)})`);
    const placement = add(
      `IFCLOCALPLACEMENT(${storeyPlacement},${add(`IFCAXIS2PLACEMENT3D(${loc},${dz},${dx})`)})`,
    );
    const geometry = geometries.get(o.id)!;
    let solid: string;
    if (geometry.kind === "profile") {
      const points = geometry.profile!.map((point) =>
        add(`IFCCARTESIANPOINT((${point.map(real).join(",")}))`),
      );
      const curve = add(`IFCPOLYLINE((${[...points, points[0]].join(",")}))`);
      const profile = add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${curve})`);
      // Profile (depth,height) maps to local IFC (-Y,+Z), swept from +X to -X.
      // Product origin is the nominal box base, retaining the existing placement.
      const point = add(
        `IFCCARTESIANPOINT((${real(o.size.width / 2)},0.,${real(o.size.height / 2)}))`,
      );
      const position = add(
        `IFCAXIS2PLACEMENT3D(${point},${profileNormal},${profileDepth})`,
      );
      solid = add(
        `IFCEXTRUDEDAREASOLID(${profile},${position},${zAxis},${real(o.size.width)})`,
      );
    } else {
      const profile = add(
        `IFCRECTANGLEPROFILEDEF(.AREA.,$,${profilePlacement},${real(o.size.width)},${real(o.size.depth)})`,
      );
      solid = add(
        `IFCEXTRUDEDAREASOLID(${profile},${add(`IFCAXIS2PLACEMENT3D(${origin},$,$)`)},${zAxis},${real(o.size.height)})`,
      );
    }
    const shape = add(
      `IFCSHAPEREPRESENTATION(${body},'Body','SweptSolid',(${solid}))`,
    );
    const definition = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape}))`);
    const visual = !!o.asset || o.provenance !== "exact";
    const type = openings.has(o.id) ? "IFCOPENINGELEMENT" : walls.has(o.id) ? "IFCWALL" : "IFCBUILDINGELEMENTPROXY";
    const predefined = type === "IFCOPENINGELEMENT" ? ".OPENING." : ".NOTDEFINED.";
    const element = add(
      `${type}(${guid(`object:${o.id}`)},${owner},${str(visual ? `${o.name} (visual only)` : o.name)},${str(o.role || o.kind)},${str(o.kind)},${placement},${definition},${str(o.id)},${predefined})`,
    );
    byId.set(o.id, element);
    const material = surfaceMaterial(scene, o);
    // IFC4 IfcRelAssociatesMaterial.NoVoidElement: an opening removes material and has none of its own.
    // Its scene material stays readable in the property set below.
    if (material && !openings.has(o.id)) {
      let binding = materials.get(material.id);
      if (!binding) {
        // IfcMaterial.Name is an IfcLabel (255 code points); full owner names
        // remain intact in Description and the existing IfcText property.
        const name = Array.from(material.name).slice(0, 255).join("");
        binding = {
          entity: add(
            `IFCMATERIAL(${str(name)},${str(material.name)},'Uncalibrated scene surface finish')`,
          ),
          objects: [],
        };
        materials.set(material.id, binding);
      }
      binding.objects.push(element);
    }
    const props = [
      ...(material
        ? [
            add(
              `IFCPROPERTYSINGLEVALUE('MaterialId',$,IFCIDENTIFIER(${str(material.id)}),$)`,
            ),
            add(
              `IFCPROPERTYSINGLEVALUE('MaterialName',$,IFCTEXT(${str(material.name)}),$)`,
            ),
          ]
        : []),
      add(
        `IFCPROPERTYSINGLEVALUE('Provenance',$,IFCLABEL(${str(o.provenance)}),$)`,
      ),
      add(`IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL(${str(o.status)}),$)`),
      add(`IFCPROPERTYSINGLEVALUE('Group',$,IFCLABEL(${str(o.group)}),$)`),
      add(
        `IFCPROPERTYSINGLEVALUE('ScenographistId',$,IFCIDENTIFIER(${str(o.id)}),$)`,
      ),
      textProperty(
        "GeometryRepresentation",
        geometry.kind === "proxy"
          ? "bounding-box proxy"
          : `authored parametric ${geometry.kind}`,
      ),
      textProperty(
        "BimSemantics",
        type === "IFCBUILDINGELEMENTPROXY" ? "generic building-element proxy; no complete BIM classification" : "authored rectangular wall/opening exchange",
      ),
      textProperty("ExportNotice", geometry.warning ?? ifcNotice(options)),
      ...(o.parentId ? [textProperty("SourceParentId", o.parentId)] : []),
      ...(o.asset ? [textProperty("SourceAsset", o.asset)] : []),
      ...(schedules.has(o.id)
        ? [textProperty("ScheduleRowKey", schedules.get(o.id)!)]
        : []),
    ];
    const pset = add(
      `IFCPROPERTYSET(${guid(`pset:${o.id}`)},${owner},'Pset_ScenographistProvenance',$,(${props.join(",")}))`,
    );
    add(
      `IFCRELDEFINESBYPROPERTIES(${guid(`rel-pset:${o.id}`)},${owner},$,$,(${element}),${pset})`,
    );
    if (!openings.has(o.id)) elements.push(element);
  }
  for (const [opening, host] of Array.from(openings)) {
    add(`IFCRELVOIDSELEMENT(${guid(`void:${opening}`)},${owner},$,$,${byId.get(host)!},${byId.get(opening)!})`);
  }
  if (elements.length)
    add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid("rel-storey")},${owner},$,$,(${elements.join(",")}),${storey})`,
    );

  for (const [id, binding] of Array.from(materials))
    add(
      `IFCRELASSOCIATESMATERIAL(${guid(`material:${id}`)},${owner},${str(id)},'Scene finish association only; no material layers or engineering properties',(${binding.objects.join(",")}),${binding.entity})`,
    );

  // Scene parentId is an organizational relation; source poses are WORLD
  // poses. Keep world placements under the storey, with explicit nested groups
  // rather than inventing structural composition or applying parent transforms twice.
  const groups = new Map<string, string>();
  for (const object of objects)
    if (objects.some((child) => child.parentId === object.id))
      groups.set(
        object.id,
        add(
          `IFCGROUP(${guid(`hierarchy:${object.id}`)},${owner},${str(object.name)},'Scenographist organizational hierarchy, not a BIM assembly','Scenographist hierarchy')`,
        ),
      );
  for (const object of objects) {
    const group = groups.get(object.id);
    if (!group) continue;
    const members = [
      byId.get(object.id)!,
      ...objects
        .filter((child) => child.parentId === object.id)
        .map((child) => groups.get(child.id) ?? byId.get(child.id)!),
    ];
    add(
      `IFCRELASSIGNSTOGROUP(${guid(`hierarchy-members:${object.id}`)},${owner},$,$,(${members.join(",")}),$,${group})`,
    );
  }

  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Scenographist limited layout handoff; no MVD certification'),'2;1');
FILE_NAME(${str(`${scene.title}.ifc`)},${str(timestamp.slice(0, 19))},('Scenographist'),('Scenographist'),'Scenographist export','Scenographist','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${lines.join("\n")}
ENDSEC;
END-ISO-10303-21;
`;
}
