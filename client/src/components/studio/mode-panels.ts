import type { ComponentType } from "react";
import type { Discipline, Scene, SceneObject, SceneOp } from "@shared/scene";
export type StudioMode = "Blockout" | "Dress" | "Light" | "Shoot";
/** What a mode panel receives from the Studio: the scene, selection and edits. */
export interface PanelProps {
  scene: Scene;
  selected: string[];
  onSelect: (id: string, extend: boolean) => void;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
}
interface Panel {
  id: string;
  mode: StudioMode;
  disciplines: Discipline[];
  component: ComponentType<PanelProps>;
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
/** Kind-specific Inspector sections (camera optics, fixture patch). */
export interface InspectorSectionProps {
  scene: Scene;
  object: SceneObject;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
}
const sections = new Map<string, ComponentType<InspectorSectionProps>>();
export function registerInspectorSection(kind: string, component: ComponentType<InspectorSectionProps>) {
  if (sections.has(kind)) throw new Error(`Inspector section already registered: ${kind}`);
  sections.set(kind, component);
  return () => {
    sections.delete(kind);
  };
}
export function inspectorSection(kind: string) {
  return sections.get(kind);
}
