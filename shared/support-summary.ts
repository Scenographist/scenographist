import { publicRelease } from "./release";

export type SupportStep = "workflow-capability" | "export-plan" | "export-create" | "app-version";
export type SupportCode = "capability-unavailable" | "request-refused" | "service-unavailable" | "no-failure";
const correlation = /^(?:[a-f0-9]{16}(?:-[A-Z]{3})?|[a-f0-9]{32}(?:-[A-Z]{3})?|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i;
const allowedSteps: readonly SupportStep[] = ["workflow-capability", "export-plan", "export-create", "app-version"];
const allowedCodes: readonly SupportCode[] = ["capability-unavailable", "request-refused", "service-unavailable", "no-failure"];

export function supportSummary(input: {
  step: SupportStep;
  code: SupportCode;
  correlationId?: unknown;
  release?: unknown;
  /** The page's own release, from Settings; other steps leave it out. */
  appRevision?: unknown;
  at: Date;
}) {
  if (!allowedSteps.includes(input.step) || !allowedCodes.includes(input.code))
    throw new Error("Unknown support event");
  const release = publicRelease(input.release, "api");
  return {
    schema: "scenographist.support-summary/v1",
    buildRevision: release.revision,
    ...(input.appRevision === undefined ? {} : { appRevision: publicRelease({ revision: input.appRevision }, "frontend").revision }),
    timestamp: input.at.toISOString(),
    step: input.step,
    code: input.code,
    correlationId: typeof input.correlationId === "string" && correlation.test(input.correlationId) ? input.correlationId : null,
  };
}
