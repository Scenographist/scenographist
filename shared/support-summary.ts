import { publicRelease } from "./release";

export type SupportStep = "workflow-capability" | "export-plan" | "export-create";
export type SupportCode = "capability-unavailable" | "request-refused" | "service-unavailable";
const correlation = /^(?:[a-f0-9]{16}(?:-[A-Z]{3})?|[a-f0-9]{32}(?:-[A-Z]{3})?|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i;
const allowedSteps: readonly SupportStep[] = ["workflow-capability", "export-plan", "export-create"];
const allowedCodes: readonly SupportCode[] = ["capability-unavailable", "request-refused", "service-unavailable"];

export function supportSummary(input: {
  step: SupportStep;
  code: SupportCode;
  correlationId?: unknown;
  release?: unknown;
  at: Date;
}) {
  if (!allowedSteps.includes(input.step) || !allowedCodes.includes(input.code))
    throw new Error("Unknown support event");
  const release = publicRelease(input.release, "api");
  return {
    schema: "scenographist.support-summary/v1",
    buildRevision: release.revision,
    timestamp: input.at.toISOString(),
    step: input.step,
    code: input.code,
    correlationId: typeof input.correlationId === "string" && correlation.test(input.correlationId) ? input.correlationId : null,
  };
}
