import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

test("executes portable experiential geometry in Chromium without a scene-schema extension", async ({
  page,
}, info) => {
  const reloads: string[] = [];
  page.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
    if (typeof payload === "string" && payload.includes('"type":"full-reload"')) reloads.push(payload);
  }));
  const port = Number(new URL(info.project.use.baseURL!).port) + 1;
  await page.route("**/api/auth/user", (route) =>
    route.fulfill({ status: 401, body: "{}" }),
  );
  await page.goto(`http://127.0.0.1:${port}/dev/gallery`);
  await expect(page.getByRole("heading", { name: "Component gallery", exact: true })).toBeVisible();
  const prefix = "/@fs" + fileURLToPath(new URL("../../", import.meta.url));
  const result = await page.evaluate(async (prefix) => {
    const load = (url: string) => import(url);
    const [exhibition, journeys, av, sceneModule, fixture, analysis, handoff, assembly] = await Promise.all([
      load(prefix + "shared/lens/experience/exhibition.ts"),
      load(prefix + "shared/lens/experience/journeys.ts"),
      load(prefix + "shared/lens/experience/audiovisual.ts"),
      load(prefix + "shared/scene.ts"),
      load(prefix + "tests/fixtures/experience/exhibition.json"),
      load(prefix + "shared/lens/experience/analysis.ts"),
      load(prefix + "shared/lens/experience/handoff.ts"),
      load(prefix + "tests/fixtures/experience/material-assembly.ts"),
    ]);
    const sample = fixture.default,
      scene = sceneModule.sceneSchema.parse(sample.scene),
      before = JSON.stringify(scene);
    const a = exhibition.analyzeExhibition(sample.plan, scene, sample.options),
      j = journeys.analyzeJourneys(sample.plan, scene);
    const p = av.projectionGeometry(sample.av.projection);
    const materialCase=assembly.materialAssembly(), materialBefore=JSON.stringify(materialCase);
    const materialRows=analysis.analyzeExperience(materialCase.p,materialCase.s).equipment;
    const files=handoff.experienceHandoff(materialCase.p,materialCase.s);
    const opaqueCase=structuredClone(materialCase),oldId=opaqueCase.s.objects[1].id,opaqueId=` ${oldId} `;
    opaqueCase.s.objects[1].id=opaqueId;
    for(const object of opaqueCase.s.objects)if(object.parentId===oldId)object.parentId=opaqueId;
    for(const item of opaqueCase.p.equipment)if(item.objectId===oldId)item.objectId=opaqueId;
    const opaqueRows=analysis.analyzeExperience(opaqueCase.p,opaqueCase.s).equipment;
    const hiddenCase=structuredClone(materialCase);
    for(const object of hiddenCase.s.objects){object.position={x:6,y:.5,z:6};object.size={width:1,height:1,depth:1};}
    hiddenCase.s.objects[1].position={x:0,y:.5,z:0};
    hiddenCase.s.objects[1].params.hidden=true;
    hiddenCase.p.routes=[{id:"walk",name:"Authored route",points:[{x:-1,z:0},{x:1,z:0}],targetWidthM:.5,assumedSpeedMps:null}];
    const hiddenBefore=JSON.stringify(hiddenCase),hiddenAnalysis=analysis.analyzeExperience(hiddenCase.p,hiddenCase.s);
    return {
      hiddenPartClearance:hiddenAnalysis.routes[0].clearanceM,
      hiddenPartConflicts:journeys.analyzeJourneys(hiddenCase.p,hiddenCase.s).routes[0].conflicts,
      effectiveVisibility:exhibition.analyzeExhibition(hiddenCase.p,hiddenCase.s).equipment.map((e:any)=>e.visible),
      retainedInventory:hiddenAnalysis.equipment.length,
      hiddenSourceUnchanged:hiddenBefore===JSON.stringify(hiddenCase),
      opaqueObjectId:opaqueRows[0].objectId,
      opaqueInheritedMaterial:opaqueRows[1].material,
      materialKeys:materialRows.map((r:any)=>r.material),
      materialAssignments:materialRows.map((r:any)=>r.materialAssignment),
      handoffFiles:Object.keys(files).length,
      materialProvenance:files["material-assignments.csv"].includes("visual only"),
      materialSourceUnchanged:materialBefore===JSON.stringify(materialCase),
      area: a.utilization.allocatedAreaM2,
      inside: a.stands[0].withinVenue,
      routeInside: a.routes[0].withinVenue,
      length: j.routes[0].lengthM,
      distanceRange: p.distanceRangeM,
      led: av.ledSurface(sample.av.led).resolution,
      disciplines: sceneModule.disciplineSchema.options,
      unchanged: before === JSON.stringify(scene),
    };
  }, prefix);
  expect(reloads, "Loading portable modules must not restart the document").toEqual([]);
  const { hiddenPartClearance, ...stableResult } = result;
  expect(hiddenPartClearance).toBeCloseTo(Math.sqrt(50.5), 12);
  expect(stableResult).toEqual({
    hiddenPartConflicts:[],
    effectiveVisibility:[false,false,true,true],
    retainedInventory:4,
    hiddenSourceUnchanged:true,
    opaqueObjectId:" panel ",
    opaqueInheritedMaterial:"panel-finish",
    materialKeys:["panel-finish","panel-finish","root-wood",null],
    materialAssignments:["explicit","inherited","inherited","unassigned"],
    handoffFiles:8,
    materialProvenance:true,
    materialSourceUnchanged:true,
    area: 20,
    inside: false,
    routeInside: false,
    length: 8,
    distanceRange: { min: 4.8, max: 8 },
    led: { width: 1536, height: 1024 },
    disciplines: ["stage", "film", "game", "architecture", "interior"],
    unchanged: true,
  });
});
