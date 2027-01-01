/**
 * Package receipts (#559, #543, #140), as docs/package-receipts.md states them:
 * GET and POST /api/exports/:id/receipts, GET /receipts/:n, and POST its
 * claims and revoke. A Worker without these routes answers 404, and the sheet
 * then says receipts are not available. Nothing here is worked out by the
 * client: every state comes from a record somebody made.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";

export interface Receiver {
  application: string;
  version: string;
  environment?: string;
}
export interface PackageReceipt {
  format: string;
  packageId: string;
  sequence: number;
  issuedAt: string;
  recipient: string;
  purpose: string;
  receiver: Receiver | null;
  requires: string[];
  source: { sceneId: string; revision: number; take: { id: string; number: number; name: string; sha256: string } };
  writer: { release: string | null; profile: number | null; settingsSha256: string };
  pack: string;
  target: string | null;
  units: string;
  files: { path: string; writer: string; bytes: number; sha256: string; format: string; units: string; fidelity: "exact" | "visual_only" }[];
  limitations: string[];
  /** Absent when none were stated. */
  rights?: { files: string[]; statement: string; validUntil?: string }[];
  receiverResult: "not run";
  productionApproval: "not given";
}
export const CLAIM_ASPECTS = ["geometry", "openings", "collision", "materials", "lights", "cameras", "patch", "sound", "cues", "schedule", "drawing", "metadata"] as const;
export const CLAIM_RESULTS = ["passed", "failed", "inconclusive"] as const;
export const CLAIM_EVIDENCE = ["software", "professional review", "physical installation"] as const;
export interface ClaimRequest {
  aspect: (typeof CLAIM_ASPECTS)[number];
  files: string[];
  receiver: Required<Receiver>;
  test: string;
  result: (typeof CLAIM_RESULTS)[number];
  observedLoss: string;
  evidence: (typeof CLAIM_EVIDENCE)[number];
  reviewer: string;
  validUntil?: string;
}
export interface JudgedClaim {
  request: ClaimRequest;
  /** Who typed it. Absent from an older Worker, where only the owner could. */
  source?: "owner" | "recipient";
  /** Whom the owner made the recipient's link for. */
  link?: { id: string; recipient: string };
  recordedAt: string;
  state: "current" | "expired" | "suspended";
  reasons: string[];
}
type Revocation = { at: string; reason: string } | null;
export interface ReceiptList {
  latest: number | null;
  receipts: { sequence: number; digest: string; issuedAt: string; recipient: string; purpose: string; revoked: Revocation }[];
}
export interface ReceiptDetail {
  receipt: PackageReceipt;
  digest: string;
  revoked: Revocation;
  problems: string[];
  state: "current" | "held" | "revoked";
  claims: JudgedClaim[];
}

/** The router's own 404. "Package not found" is a real answer from the route. */
export const routeMissing = (error: unknown) => errorStatus(error) === 404 && serverReason((error as Error).message) === "Not found";

export function usePackageReceipts(packageId: string | null, enabled: boolean) {
  const [chosen, setChosen] = useState<{ packageId: string | null; sequence: number } | null>(null);
  const list = useQuery<ReceiptList | "unavailable">({
    queryKey: ["package-receipts", packageId],
    enabled: enabled && !!packageId,
    staleTime: 0,
    queryFn: async () => {
      try {
        const body = (await (await apiRequest("GET", `/api/exports/${packageId}/receipts`)).json()) as Partial<ReceiptList> | null;
        if (!Array.isArray(body?.receipts)) throw new Error("The server did not return this package's receipts.");
        return body as ReceiptList;
      } catch (error) {
        if (routeMissing(error)) return "unavailable";
        throw error;
      }
    },
  });
  const issued = list.data && list.data !== "unavailable" ? list.data : null;
  const sequence = chosen?.packageId === packageId ? chosen!.sequence : (issued?.latest ?? null);
  // Only the receipt shown is read in full.
  const detail = useQuery<ReceiptDetail>({
    queryKey: ["package-receipts", packageId, sequence],
    enabled: enabled && !!packageId && !!issued && sequence !== null,
    // A check can expire or a stored file change between two openings.
    staleTime: 0,
    queryFn: async () => {
      const body = (await (await apiRequest("GET", `/api/exports/${packageId}/receipts/${sequence}`)).json()) as Partial<ReceiptDetail> | null;
      if (!body?.receipt || !Array.isArray(body.claims)) throw new Error("The server did not return the receipt.");
      return body as ReceiptDetail;
    },
  });
  return {
    enabled,
    list,
    issued,
    detail,
    sequence,
    choose: (n: number) => setChosen({ packageId, sequence: n }),
  };
}
export type Receipts = ReturnType<typeof usePackageReceipts>;

/** The parts recordedStates reads. */
export interface ReceiptsRead {
  enabled: boolean;
  list: { data?: ReceiptList | "unavailable"; isError: boolean };
  issued: ReceiptList | null;
  detail: { data?: ReceiptDetail; isError: boolean };
  sequence: number | null;
}

export const receiverName = (r: Receiver) => `${r.application} ${r.version}${r.environment ? ` on ${r.environment}` : ""}`;
const unique = (list: string[]) => Array.from(new Set(list)).join(", ");

export interface RecordedState {
  mark: string;
  state: "recorded" | "failed" | "not-yet";
  text: string;
}
/**
 * The two delivery states the app cannot see for itself. They stay "not yet"
 * unless a check still holds, and they quote that check: a passed or
 * inconclusive check needed the files open in the receiver it names, a failed
 * one may never have opened them. Null means nothing is recorded at all: one
 * receipt without a check says nothing about the package's other receipts, and
 * receipts that were not read say nothing either.
 */
export function recordedStates({ enabled, list, issued, detail: read, sequence }: ReceiptsRead): { checked: RecordedState; opened: RecordedState } | null {
  if (!enabled || list.data === "unavailable") return null;
  const unread = list.isError || read.isError;
  if (unread || !issued || (sequence !== null && !read.data)) {
    const why = unread ? "receipts could not be read" : "reading receipts";
    return {
      checked: { mark: "○", state: "not-yet", text: `Not known whether a check is recorded · ${why}` },
      opened: { mark: "○", state: "not-yet", text: `Not known whether an opening is recorded · ${why}` },
    };
  }
  const detail = read.data;
  if (!detail) return null;
  const others = issued.receipts.length > 1;
  if (!detail.claims.length) {
    if (!others) return null;
    return {
      checked: { mark: "○", state: "not-yet", text: `No check is recorded on receipt ${detail.receipt.sequence} · other receipts of this package may hold one` },
      opened: { mark: "○", state: "not-yet", text: `Receipt ${detail.receipt.sequence} does not record an opening · other receipts of this package may` },
    };
  }
  const held = detail.claims.filter((c) => c.state === "current");
  if (!held.length) {
    const why = unique(detail.claims.flatMap((c) => c.reasons));
    const text = detail.state === "revoked" ? "the receipt was revoked" : detail.state === "held" ? "the stored files no longer match the receipt" : why;
    return {
      checked: { mark: "○", state: "not-yet", text: `No check ${others ? `on receipt ${detail.receipt.sequence}` : "for this package"} holds now · ${text}` },
      opened: { mark: "○", state: "not-yet", text: "Not recorded as opened by a check that still holds" },
    };
  }
  const said = unique(held.map((c) => `${c.request.aspect} ${c.request.result} in ${c.request.receiver.application} ${c.request.receiver.version} (${c.request.evidence}, by ${c.request.reviewer}${c.source === "recipient" ? ", sent by the recipient" : ""})`));
  const failed = held.some((c) => c.request.result === "failed");
  const passed = held.some((c) => c.request.result === "passed");
  const opened = held.filter((c) => c.request.result !== "failed");
  return {
    checked: {
      mark: failed ? "✕" : passed ? "✓" : "~",
      state: failed ? "failed" : passed ? "recorded" : "not-yet",
      text: `${failed ? "A recorded check failed" : passed ? "Check recorded" : "Checked, inconclusive"} · ${said}`,
    },
    opened: opened.length
      ? { mark: "✓", state: "recorded", text: `Opened in ${unique(opened.map((c) => receiverName(c.request.receiver)))}, as the recorded check states` }
      : { mark: "○", state: "not-yet", text: `Not recorded as opened · the failed check names ${unique(held.map((c) => receiverName(c.request.receiver)))}` },
  };
}
