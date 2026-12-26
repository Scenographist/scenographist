import type { Scene } from "../../shared/scene";
export function rigMvr(scene: Scene): Uint8Array;
export function writeDxf(scene: Scene): string;
export function writeLayoutGlb(scene: Scene): Uint8Array;
export function writeIfc(scene: Scene, timestamp?: string): string;
export function writeLayoutUsda(scene: Scene): string;
export interface Measurement {
  name: string; quantity: string; unit: string;
  expected: number | null; actual: number | null; tolerance: number;
  outcome: "pass" | "fail" | "unmeasured";
}
export function measurement(name: string, quantity: string, unit: string, expected: number | null, actual: number | null, tolerance: number): Measurement;
export function receiptOutcome(measurements: Measurement[]): "passed" | "failed" | "incomplete" | "unavailable";
export function assertValidRecord<T>(kind: string, document: T): T;
