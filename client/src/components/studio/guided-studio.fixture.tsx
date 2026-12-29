/** For tests: the simple Studio with what the page keeps for it. */
import { useState, type ComponentProps } from "react";
import { vi } from "vitest";
import { GuidedStudio } from "./guided-studio";
import type { PrecisionAt } from "./precision-panel";

type Props = ComponentProps<typeof GuidedStudio>;
export const guidedTools = () => ({ onRehearse: vi.fn(), onExport: vi.fn(), onShare: vi.fn(), onTakes: vi.fn(), onField: vi.fn(), onNewScene: vi.fn(), onMeasure: vi.fn(), onNote: vi.fn(), onDraw: vi.fn(),
  onBuildSheet: vi.fn(), onMode: vi.fn(), onDock: vi.fn() }) satisfies Props["tools"];
const panels: Props["panels"] = { groups: null, fields: () => null, keepFields: false, units: null, siteCount: 0 };

export function Guided({ precision = null, ...props }: Omit<Props, "precision" | "onPrecision" | "panels"> & { precision?: PrecisionAt | null; panels?: Props["panels"] }) {
  const [at, setAt] = useState(precision);
  return <GuidedStudio panels={panels} {...props} precision={at} onPrecision={setAt} />;
}
