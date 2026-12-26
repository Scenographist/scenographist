/**
 * Receiving-tool help (#362, #148): what each handoff file is, how to choose it,
 * how to check it in the tool that receives it, and what has actually been
 * tested in a named receiving application.
 *
 * Only content lives here; receiving-help.test.ts checks it against the real
 * Export dialog targets, the build-sheet export labels, the fixtures and the
 * dated records in docs/receiving/. An evidence claim cites a record file that
 * exists in this repository; anything else is "pending" or "none".
 *
 * No entry offers a network action: every example is something a person reads
 * or does in their own tool.
 */

export type ReceivingFormat = "step" | "ifc" | "dxf" | "glb" | "usd" | "mvr";

/** Where the file is made, with the exact label the UI shows. */
export type ReceivingAction =
  | {
      where: "build-sheet";
      button: "Solid (STEP)";
      unavailableButton: "STEP unavailable";
    }
  | {
      where: "export-dialog";
      pack: "Previs pack" | "Stage pack" | "Engine pack" | "BIM pack";
      target: string;
      path: string;
    };

/**
 * What a named receiving application did with the file.
 * - receiver: a dated record of a real application run, in docs/receiving/.
 * - fileCheck: a parser or geometry kernel read the file. Never an import result.
 * - pending: a run exists or is approved but is not in a merged record.
 */
export type Evidence =
  | {
      kind: "receiver";
      tool: string;
      version: string;
      date: string;
      record: string;
      cameAcross: string;
      didNot: string;
    }
  | {
      kind: "fileCheck";
      checker: string;
      date: string;
      record: string;
      note: string;
    }
  | { kind: "pending"; tool: string; status: string; nextStep: string };

export interface ReceivingHelpEntry {
  format: ReceivingFormat;
  /** Short name used in the UI. */
  name: string;
  /** The name expanded in plain language, for first use. */
  expanded: string;
  action: ReceivingAction;
  /** One sentence. */
  purpose: string;
  chooseWhen: string;
  input: string;
  output: string;
  /** As the file declares them; matches the Export dialog's units line. */
  units: string;
  /** "piece" files have no scene position; "scene" files carry world placement. */
  placement: "piece" | "scene";
  cost: string;
  /** A receiving application is needed to open or use the file. */
  needs: string;
  example: string;
  /** Steps to check the file in the receiving tool. */
  check: string[];
  unitMismatch: string;
  /** What a file check, or a headless run, cannot tell you. */
  limits: string[];
  recovery: { problem: string; nextStep: string }[];
  evidence: Evidence[];
  /** Search words, scoped to receiving tools. */
  aliases: string[];
}

const NO_CREDITS =
  "No credits are spent: the file is written by Scenographist itself, with no provider call.";
const NOT_ROUND_TRIP =
  "Nothing has been tested coming back: these records cover opening the file, not saving it again or re-importing it.";

export const RECEIVING_HELP: ReceivingHelpEntry[] = [
  {
    format: "step",
    name: "STEP",
    expanded:
      "STEP (ISO 10303, the standard file for exact solid models that CAD programs exchange)",
    action: {
      where: "build-sheet",
      button: "Solid (STEP)",
      unavailableButton: "STEP unavailable",
    },
    purpose:
      "Gives a workshop or CAD user the exact solids of one build-sheet piece.",
    chooseWhen:
      "Choose a solid model when someone will measure, edit or machine one piece in a CAD program. It is not a scene layout.",
    input:
      "One exact build-sheet piece: a platform, a stair or a stepped platform.",
    output:
      "One file, <piece name>-build-sheet.step (STEP AP214), with one solid per part of the piece, for example Deck and Frame.",
    units: "millimetres, Z up",
    placement: "piece",
    cost: NO_CREDITS,
    needs: "A CAD program that opens STEP, such as FreeCAD.",
    example:
      "The test platform is 2.4 m wide, 1.2 m deep and 0.4 m high with a 0.1 m deck. Its STEP has two solids: Deck, 2400 × 1200 × 100 mm on top (Z 300 to 400 mm), and Frame, 2400 × 1200 × 300 mm below it.",
    check: [
      "Open the build sheet's Dimensions list: it gives the sizes to expect, and * marks the ones a person has not yet checked.",
      "In your CAD program, measure one known edge, such as the platform's long edge. It should read 2400 mm.",
      "Count the solids: one per part of the piece (2 for the test platform).",
      "The piece sits at the origin, X across its width and centred, Y from front (0) to back, Z up from 0. Its position and rotation in the scene are not in the file.",
    ],
    unitMismatch:
      "If the long edge reads 2.4, the program took millimetres as metres; 240 means centimetres; 2 400 000 means it scaled again. The file itself always says millimetres.",
    limits: [
      "Shape and names are separate results: a program can measure every solid correctly and still not show the part names (Deck, Frame, Step 1).",
      "A program run without its interface cannot show colours, its import options dialog, or what you see in its model tree.",
      "A file check by a geometry kernel shows the file is readable and correct; it does not show how a CAD program will import it.",
      NOT_ROUND_TRIP,
    ],
    recovery: [
      {
        problem: "The button reads STEP unavailable.",
        nextStep:
          "The piece is generated, so its geometry is visual only. Rebuild it as exact geometry from its build sheet, then export again.",
      },
      {
        problem: "The file opens but shows no solid.",
        nextStep:
          "Open it with the program's STEP import, not a mesh import. If it is still empty, download it again from the build sheet: an interrupted download leaves a short file.",
      },
    ],
    evidence: [
      {
        kind: "fileCheck",
        checker: "OpenCascade (cadquery-ocp 7.9.3.1.1)",
        date: "2026-12-10",
        record: "docs/receiving/2026-12-10-step-templates.json",
        note: "Every part's size, position and name read back from the route's own files; millimetres confirmed.",
      },
      {
        kind: "receiver",
        tool: "FreeCAD",
        version: "1.1.3",
        date: "2026-12-10",
        record: "docs/receiving/2026-12-10-step-freecad.json",
        cameAcross:
          "Every solid of the platform, stair and stepped platform, with its size, position and volume in millimetres, run without the interface (FreeCADCmd) and default import settings.",
        didNot:
          "Part names: solids arrive named after the piece (platform, platform001), not Deck or Frame.",
      },
    ],
    aliases: [
      "step",
      "stp",
      "ap214",
      "iso 10303",
      "solid",
      "solid model",
      "cad",
      "freecad",
      "build sheet",
      "workshop",
    ],
  },
  {
    format: "ifc",
    name: "IFC",
    expanded:
      "IFC (Industry Foundation Classes, the open file format for building models; this is version IFC4)",
    action: {
      where: "export-dialog",
      pack: "BIM pack",
      target: "IFC4",
      path: "bim/scene.ifc",
    },
    purpose:
      "Places the whole scene in a building model that architects and BIM tools can coordinate with.",
    chooseWhen:
      "Choose it when your scene must sit in an architect's or venue's building model, at the right place, with each object identifiable.",
    input: "The scene's drawn objects: visible, and not parts or worlds.",
    output:
      "bim/scene.ifc: a Project, Site, Building and one storey called Floor, with every drawn object in that storey. Boxes, ramps and stairs are exact. Generated objects become measured boxes whose names end in (visual only); lights, fixtures and cameras become labelled boxes.",
    units: "metres, Z up",
    placement: "scene",
    cost: NO_CREDITS,
    needs:
      "A BIM application that opens IFC4, such as Bonsai for Blender, Revit or Archicad.",
    example:
      "In the test scene, Flat is rotated 20° about X, −35° about Y and 15° about Z. In the IFC its centre is at (−3, 1.5, 1.9) m with Z up, and its own up direction leans to (−0.43, −0.28, 0.86).",
    check: [
      "Open the file as a project (in Bonsai: File > Open IFC Project), not as geometry added to another model, and check the project unit is metres.",
      "Find each object by its name, or by ScenographistId in Pset_ScenographistProvenance: that is the object's id in your scene.",
      "Before trusting placement, check one plain object (Deck: centre (0, 0, 0.2) m) and one rotated object (Flat, above).",
      "Compare the object count with the BIM pack's schedule (bim/schedule.csv) and the readiness panel's drawn objects.",
    ],
    unitMismatch:
      "If Deck reads 8000 wide instead of 8, the program assumed millimetres; set the project unit to metres or check the import unit option.",
    limits: [
      "Scenographist checks the file with IfcOpenShell, a parser and geometry kernel. That shows the file is valid and placed as the scene says; it does not show how a BIM application imports it.",
      "A door or window does not cut its wall in this file: read back by a parser on 23 December, the wall kept its full volume. Tell the receiver where the openings are.",
      "Every object is a generic building-element proxy: no wall, slab or stair classes, and no engineering certification.",
      NOT_ROUND_TRIP,
    ],
    recovery: [
      {
        problem: "An object is missing.",
        nextStep:
          "Hidden objects, parts and worlds are not written, and the Leave out options remove blockout or visual-only objects. Check the Export dialog's warnings, then make the object visible or change the option.",
      },
      {
        problem: "No IFC reader is available to you.",
        nextStep:
          "Use the BIM pack's DXF (interim for DWG) for plan geometry, or the Engine pack's GLB to look at the scene, and ask the project owner which IFC reader to approve.",
      },
    ],
    evidence: [
      {
        kind: "fileCheck",
        checker: "IfcOpenShell 0.9.0.post1",
        date: "2026-12-10",
        record: "docs/receiving/2026-12-10-ifc-file-validity.json",
        note: "Valid IFC4, every object in place to 1 mm, project > site > building > storey, hidden object absent.",
      },
      {
        kind: "pending",
        tool: "Bonsai",
        status:
          "Approved for a local, file-only run on 10 December, but not run: it cannot be downloaded in the current environment.",
        nextStep:
          "A successful import needs a named Bonsai version opening this exact file and showing every drawn object, by GlobalId, within 1 mm of the scene, in metres, with the rotated Flat's axes right and the visual-only boxes still labelled. That result then goes in a dated record.",
      },
    ],
    aliases: [
      "ifc",
      "ifc4",
      "bim",
      "building model",
      "industry foundation classes",
      "bonsai",
      "blenderbim",
      "revit",
      "archicad",
      "coordination",
    ],
  },
  {
    format: "dxf",
    name: "DXF",
    expanded:
      "DXF (Drawing Exchange Format, the open drawing file most CAD programs read)",
    action: {
      where: "export-dialog",
      pack: "Stage pack",
      target: "Layout (DXF, 3D faces)",
      path: "stage/layout.dxf",
    },
    purpose:
      "Gives a CAD drafter the scene layout as 3D faces on two layers, EXACT and VISUAL_ONLY.",
    chooseWhen:
      "Choose it for a CAD drawing of the whole layout, or to make a DWG: open it in a DWG program and save as DWG.",
    input: "The scene's drawn objects.",
    output: "stage/layout.dxf (the BIM pack writes bim/scene.dxf too).",
    units: "metres",
    placement: "scene",
    cost: NO_CREDITS,
    needs: "A CAD program that opens DXF.",
    example:
      "In the test scene, Deck's faces land 8 m wide on the EXACT layer.",
    check: [
      "Measure one known edge (Deck: 8 m).",
      "Look for the EXACT and VISUAL_ONLY layers.",
    ],
    unitMismatch: "If Deck reads 8000, the program assumed millimetres.",
    limits: [
      "Blender's importer merges each layer's faces into one mesh, so single objects are not kept.",
      NOT_ROUND_TRIP,
    ],
    recovery: [
      {
        problem: "You need DWG.",
        nextStep:
          "DWG is desktop only: open the DXF in any DWG program and save as DWG.",
      },
    ],
    evidence: [
      {
        kind: "receiver",
        tool: "Blender",
        version: "4.0.2",
        date: "2026-12-09",
        record: "docs/receiving/2026-12-09-blender.json",
        cameAcross:
          "Faces on both layers within 1 µm, metres, the EXACT and VISUAL_ONLY layers.",
        didNot: "Single objects: each layer arrives as one mesh.",
      },
    ],
    aliases: [
      "dxf",
      "dwg",
      "autocad",
      "drawing",
      "cad drawing",
      "layout drawing",
    ],
  },
  {
    format: "glb",
    name: "GLB",
    expanded:
      "GLB (binary glTF, a common 3D model file for viewers and game engines)",
    action: {
      where: "export-dialog",
      pack: "Engine pack",
      target: "Scene layout (GLB)",
      path: "engine/scene.glb",
    },
    purpose: "Shows the whole scene in a 3D viewer or game engine.",
    chooseWhen:
      "Choose it for a visual preview or to start a game-engine scene.",
    input: "The scene's drawn objects.",
    output: "engine/scene.glb, with each object's id as a custom property.",
    units: "metres",
    placement: "scene",
    cost: NO_CREDITS,
    needs: "A viewer, Blender or a game engine.",
    example:
      "In the test scene, every object arrives in Blender in place, to 1 µm.",
    check: [
      "Measure one known object (Deck: 8 m wide).",
      "Check an object's custom properties for its id.",
    ],
    unitMismatch:
      "If Deck reads 800 or 0.08, the program applied a scale on import.",
    limits: [
      "Two objects with the same name are renamed by Blender (Chair, Chair.001); the id property still tells them apart.",
      NOT_ROUND_TRIP,
    ],
    recovery: [
      {
        problem: "An object is missing.",
        nextStep:
          "Check the Export dialog's warnings for objects left out by the package options.",
      },
    ],
    evidence: [
      {
        kind: "receiver",
        tool: "Blender",
        version: "4.0.2 and 5.3.1",
        date: "2026-12-09",
        record: "docs/receiving/2026-12-09-blender.json",
        cameAcross:
          "All 9 objects in place to 1 µm, ids, provenance, materials by name, metres, Z up.",
        didNot: "Duplicate names are renamed.",
      },
      {
        kind: "receiver",
        tool: "Godot",
        version: "4.7.2",
        date: "2026-12-21",
        record: "docs/receiving/2026-12-21-engine-handoff.json",
        cameAcross:
          "Every visible object as its own mesh, run without the interface. The Godot package's collision.glb became physics bodies with both name-suffix import settings on.",
        didNot:
          "Door openings in collision: the test walk stopped at the doorway, because an opening does not cut its wall's collider.",
      },
    ],
    aliases: [
      "glb",
      "gltf",
      "preview",
      "viewer",
      "game engine",
      "unity",
      "unreal",
      "godot",
      "blender",
    ],
  },
  {
    format: "usd",
    name: "USD",
    expanded:
      "USD (Universal Scene Description, the layered scene format used in film and animation pipelines)",
    action: {
      where: "export-dialog",
      pack: "Previs pack",
      target: "USD scene (layout and asset layers)",
      path: "previs/scene.usda",
    },
    purpose: "Hands the scene to a previs or animation pipeline as layers.",
    chooseWhen:
      "Choose it when a film or animation team will build on the layout, cameras and lights.",
    input:
      "The scene, with Film lens cameras and Stage lens fixtures if it has them.",
    output: "previs/scene.usda with layout, asset, light and camera layers.",
    units: "centimetres, Y up",
    placement: "scene",
    cost: NO_CREDITS,
    needs: "A USD-aware program such as Blender 5.",
    example:
      "In the test scene, Blender converts centimetres to metres and Y up to Z up, and every box lands within 1 µm.",
    check: [
      "Measure one known object.",
      "Check the camera and the lights are there.",
    ],
    unitMismatch:
      "If Deck reads 800 wide in a metre scene, the centimetres were not converted.",
    limits: [
      "Materials and Scenographist's own attributes do not come across; generated assets arrive as empties.",
      NOT_ROUND_TRIP,
    ],
    recovery: [
      {
        problem: "Your Blender has no USD import.",
        nextStep:
          "Some Linux packages build Blender without USD; use an official Blender build.",
      },
    ],
    evidence: [
      {
        kind: "receiver",
        tool: "Blender",
        version: "5.3.1",
        date: "2026-12-09",
        record: "docs/receiving/2026-12-09-blender.json",
        cameAcross:
          "Layout boxes, both lights and the camera in place to 1 µm, cm to m and Y up to Z up applied.",
        didNot:
          "Materials and Scenographist attributes; asset prims arrive as empties.",
      },
    ],
    aliases: ["usd", "usda", "previs", "film", "animation", "pipeline"],
  },
  {
    format: "mvr",
    name: "MVR",
    expanded:
      "MVR (My Virtual Rig, the lighting rig exchange format, with GDTF fixture descriptions)",
    action: {
      where: "export-dialog",
      pack: "Stage pack",
      target: "MVR with GDTF fixtures",
      path: "stage/rig.mvr",
    },
    purpose: "Hands the lighting rig to a lighting console or visualiser.",
    chooseWhen:
      "Choose it when a lighting programmer needs the fixtures, their addresses and positions.",
    input: "A scene with Stage lens fixtures.",
    output:
      "stage/rig.mvr with generic GDTF fixture profiles. It is only written when the scene has fixtures.",
    units: "millimetres",
    placement: "scene",
    cost: NO_CREDITS,
    needs:
      "A lighting visualiser or console that reads MVR, such as BlenderDMX.",
    example:
      "Choose Rig MVR: Flat (for BlenderDMX) when the receiver is BlenderDMX.",
    check: ["Check each fixture's position and its DMX address."],
    unitMismatch:
      "If a fixture sits 1000 times too far away, the program read millimetres as metres.",
    limits: [
      "BlenderDMX 2.3.2 places nested fixtures at their local position and re-aims static fixtures, so use the flat option for it.",
      NOT_ROUND_TRIP,
    ],
    recovery: [
      {
        problem: "No MVR file was written.",
        nextStep:
          "The scene has no fixtures yet: add them in the Stage lens, then export again.",
      },
    ],
    evidence: [
      {
        kind: "receiver",
        tool: "BlenderDMX",
        version: "2.3.2 in Blender 5.3.1",
        date: "2026-12-21",
        record: "docs/receiving/2026-12-21-stage-sparse.json",
        cameAcross:
          "Flat rigs: fixture positions within 1 mm, DMX modes, addresses and aims.",
        didNot:
          "Nested rigs' fixture positions, and the mounting rotation of static fixtures.",
      },
    ],
    aliases: ["mvr", "gdtf", "lighting", "rig", "console", "blenderdmx", "dmx"],
  },
];

/** A decision helper built only from options the product offers. */
export interface ChooserAnswer {
  need: string;
  answer: string;
  formats: ReceivingFormat[];
}

export const RECEIVING_CHOOSER: ChooserAnswer[] = [
  {
    need: "I need geometry someone can edit in CAD",
    answer:
      "For one exact piece, use the build sheet's Solid (STEP). For the whole layout, use the Stage pack's DXF.",
    formats: ["step", "dxf"],
  },
  {
    need: "I need the scene to fit an architect's or venue's model",
    answer:
      "Use the BIM pack: IFC4 with the schedule (CSV). Check one plain and one rotated object before trusting the placement.",
    formats: ["ifc"],
  },
  {
    need: "I need a visual preview",
    answer:
      "Use the Engine pack's Scene layout (GLB) for a viewer or game engine, or the Previs pack's USD scene for a film pipeline.",
    formats: ["glb", "usd"],
  },
  {
    need: "My STEP piece has no position in the scene",
    answer:
      "That is by design: a build-sheet STEP is one piece at its own origin. For where it stands, use a scene file (IFC, DXF or GLB), which keeps every object's world position.",
    formats: ["step", "ifc", "dxf", "glb"],
  },
  {
    need: "An object I expected is not in the file",
    answer:
      "In the Export sheet, Check files lists notes such as objects left out by the package options. After the export, the readiness report lists visual proxies and assumptions. Hidden objects, parts and worlds are never written.",
    formats: [],
  },
  {
    need: "No export suits my program",
    answer:
      "Each target shows its status. Desktop only and Soon targets are not written: for DWG, open the DXF in a DWG program and save as DWG. Otherwise pick the closest open format above and tell the project owner which program you need.",
    formats: ["dxf"],
  },
  {
    need: "A file I expected is missing from the package",
    answer:
      "A missing file is different from an unsupported format. A Built in target writes its file only when the scene has what it needs (MVR needs fixtures). A file that failed or whose link expired shows that state; export again. A Soon or Desktop only target is unsupported and never written.",
    formats: ["mvr"],
  },
];

/** The plain sentence for an entry's evidence, never stronger than the records. */
export function evidenceSummary(
  entry: Pick<ReceivingHelpEntry, "evidence">,
): string {
  const receivers = entry.evidence.filter((e) => e.kind === "receiver");
  const pending = entry.evidence.filter((e) => e.kind === "pending");
  const checks = entry.evidence.filter((e) => e.kind === "fileCheck");
  const parts: string[] = [];
  if (receivers.length)
    parts.push(
      `Tested in ${receivers.map((e) => `${e.tool} ${e.version} (${e.date})`).join(", ")}.`,
    );
  else
    parts.push(
      "No receiving application has been confirmed for this file yet.",
    );
  if (pending.length)
    parts.push(`Pending: ${pending.map((e) => e.tool).join(", ")}.`);
  if (checks.length)
    parts.push(
      "The file itself has been checked by a parser, which is not an import test.",
    );
  return parts.join(" ");
}

/** Search receiving help only: by format, alias or need. Empty for anything else. */
export function searchReceivingHelp(query: string): {
  entries: ReceivingHelpEntry[];
  answers: ChooserAnswer[];
} {
  const q = query.trim().toLowerCase();
  if (!q) return { entries: [], answers: [] };
  const entries = RECEIVING_HELP.filter(
    (e) =>
      e.format === q ||
      e.name.toLowerCase() === q ||
      e.aliases.some((a) => a === q || (q.length >= 3 && a.includes(q))),
  );
  const answers = RECEIVING_CHOOSER.filter(
    (a) => q.length >= 3 && a.need.toLowerCase().includes(q),
  );
  return { entries, answers };
}
