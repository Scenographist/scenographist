import type { Scene } from "../../shared/scene";
export function rigMvr(scene: Scene): Uint8Array;
export function writeDxf(scene: Scene): string;
export function writeLayoutGlb(scene: Scene): Uint8Array;
export function writeIfc(scene: Scene, timestamp?: string): string;
export function writeLayoutUsda(scene: Scene): string;
