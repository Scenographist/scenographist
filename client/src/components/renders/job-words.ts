import type { JobCharge, JobChild } from "@shared/schema";

/** One row of GET /api/generate/jobs, the newest 50 jobs. */
export interface ListedJob {
  id: string;
  mode: string | null;
  kind?: string | null;
  status: string;
  url?: string | null;
  charge?: JobCharge;
  error?: string | null;
  reason?: string | null;
  createdAt: string;
  sceneId: string | null;
  sceneTitle: string | null;
  /** A finished model for an object that is in the scene with another model, or none: the two can be compared. */
  comparable?: boolean;
}

/** In the Studio's address: the finished job to open beside what is in the scene now. */
export const FINISH_PARAM = "finish";

const KINDS: Record<string, string> = {
  object: "3D object",
  world: "World",
  segmentation: "Split into parts",
  image_layout: "Layout from an image",
  image: "Picture",
};
/** Jobs from before kinds were stored have only a mode. */
const MODES: Record<string, string> = { Image: "Picture", Video: "Video", "3D": "3D object", CAD: "CAD part" };
export const kindWords = (job: { kind?: string | null; mode?: string | null }) =>
  KINDS[job.kind ?? ""] ?? MODES[job.mode ?? ""] ?? "Job";

export const renderName = (kind: string, name: string | null | undefined) => (name ? `${name} · ${kind}` : kind);

/** Only what the account's record says; a job without one never reads as free. */
export function chargeWords(charge: JobCharge | undefined): string {
  if (!charge || charge.state === "none") return "Charge not recorded";
  if (charge.state === "released") return charge.reason ?? "Not charged.";
  const amount = `${charge.credits} ${charge.credits === 1 ? "credit" : "credits"}`;
  if (charge.state === "settled") return `${amount} charged`;
  return charge.reason ? `${amount} held. ${charge.reason}` : `${amount} held`;
}

export const STATUS_WORDS: Partial<Record<JobChild["status"], string>> = {
  failed: "Failed",
  interrupted: "Interrupted",
  blocked: "Blocked",
  running: "Running",
  queued: "Waiting",
};

/** Why a job ended without a result; null while it can still finish. */
export function reasonWords(job: JobChild): string | null {
  if (job.reconciliationRequired) return "The provider did not say how this ended. It cannot be tried again while that is unknown.";
  if (job.status === "failed") return `Why it failed: ${job.error ?? "no reason was recorded."}`;
  if (job.status === "blocked") return `Why it is blocked: ${job.reason ?? "no reason was recorded."} It cannot be tried again.`;
  if (job.status === "interrupted") return `Why it stopped: ${job.reason ?? "no reason was recorded."}`;
  return null;
}

/** Reported percent, or null: 0 is also what is stored before any report. A value below 1 is a fraction; 1 is 1%. */
export const percent = (progress: number | null) => (progress ? Math.round(Math.min(100, progress < 1 ? progress * 100 : progress)) : null);

export const askedAt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
