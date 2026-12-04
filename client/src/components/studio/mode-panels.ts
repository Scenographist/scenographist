import type { ComponentType } from "react";
import type { Discipline, Scene } from "@shared/scene";
export type StudioMode = "Blockout" | "Dress" | "Light" | "Shoot";
interface Panel {
  id: string;
  mode: StudioMode;
  disciplines: Discipline[];
  component: ComponentType<{ scene: Scene }>;
}
const panels = new Map<string, Panel>();
export function registerModePanel(panel: Panel) {
  if (panels.has(panel.id))
    throw new Error(`Panel already registered: ${panel.id}`);
  panels.set(panel.id, panel);
  return () => {
    panels.delete(panel.id);
  };
}
export function modePanels(mode: StudioMode, discipline: Discipline) {
  return Array.from(panels.values()).filter(
    (p) => p.mode === mode && p.disciplines.includes(discipline),
  );
}
