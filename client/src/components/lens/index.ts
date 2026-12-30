// Registers the discipline lenses with the Studio (#15–#18): object shapes,
// mode panels and Inspector sections. Imported once by the Studio page.
import "./renderers";
import "@/components/equipment/renderers";
import { LedScreenInspector, LoudspeakerInspector, ProjectionSurfaceInspector, ProjectorInspector, RIGGING_INSPECTORS } from "@/components/equipment/inspector";
import { registerInspectorSection, registerModePanel } from "@/components/studio/mode-panels";
import { CameraInspector, FilmShootPanel, LedWallInspector } from "./film";
import { FixtureInspector, LightingPositionInspector, StageLightPanel } from "./stage";
import { GamesBlockoutPanel } from "./games";
import { ArchDaylightPanel, ArchPlanPanel, ArchSchedulePanel } from "./arch";

const arch = ["architecture", "interior"] as const;
const once = (fn: () => void) => {
  try {
    fn();
  } catch {
    // Already registered (hot reload re-runs this module).
  }
};
once(() => registerModePanel({ id: "film-shoot", mode: "Shoot", disciplines: ["film"], component: FilmShootPanel }));
once(() => registerModePanel({ id: "stage-light", mode: "Light", disciplines: ["stage"], component: StageLightPanel }));
once(() => registerModePanel({ id: "games-blockout", mode: "Blockout", disciplines: ["game"], component: GamesBlockoutPanel }));
once(() => registerModePanel({ id: "arch-plan", mode: "Blockout", disciplines: [...arch], component: ArchPlanPanel }));
once(() => registerModePanel({ id: "arch-daylight", mode: "Light", disciplines: [...arch], component: ArchDaylightPanel }));
once(() => registerModePanel({ id: "arch-schedule", mode: "Dress", disciplines: [...arch], component: ArchSchedulePanel }));
once(() => registerInspectorSection("camera", CameraInspector));
once(() => registerInspectorSection("fixture", FixtureInspector));
once(() => registerInspectorSection("lighting_position", LightingPositionInspector));
once(() => registerInspectorSection("led_wall", LedWallInspector));
once(() => registerInspectorSection("loudspeaker", LoudspeakerInspector));
once(() => registerInspectorSection("projector", ProjectorInspector));
once(() => registerInspectorSection("projection_surface", ProjectionSurfaceInspector));
once(() => registerInspectorSection("led_screen", LedScreenInspector));
once(() => Object.entries(RIGGING_INSPECTORS).forEach(([kind, section]) => registerInspectorSection(kind, section)));
