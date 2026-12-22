export interface Measurement {
  name: string; quantity: string; unit: string;
  expected: number | null; actual: number | null; tolerance: number;
  outcome: "pass" | "fail" | "unmeasured";
}
export function measurement(name: string, quantity: string, unit: string, expected: number | null, actual: number | null, tolerance: number): Measurement;
export function receiptOutcome(measurements: Measurement[]): "passed" | "failed" | "incomplete" | "unavailable";
