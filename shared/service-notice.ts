/** Service notices (#1323): written by an operator, read by everyone. */
import { z } from "zod";

export const NOTICE_SEVERITIES = ["info", "maintenance", "degraded", "outage"] as const;
export type NoticeSeverity = (typeof NOTICE_SEVERITIES)[number];
export const NOTICE_AREA_MAX = 60;
export const NOTICE_BODY_MAX = 300;
/** Planned maintenance is announced this long before it starts. */
export const MAINTENANCE_LEAD_MS = 7 * 24 * 60 * 60 * 1000;
/** Most notices shown at once; the most severe come first. */
export const NOTICES_SHOWN = 3;

/** What anyone may read: no author and no history. */
export const publicNoticeSchema = z.object({
  id: z.string(),
  severity: z.enum(NOTICE_SEVERITIES),
  area: z.string(),
  body: z.string(),
  startsAt: z.string(),
  endsAt: z.string().nullable(),
});
export type PublicNotice = z.infer<typeof publicNoticeSchema>;
export const noticesResponseSchema = z.object({ notices: z.array(publicNoticeSchema) });

export interface AdminNotice extends PublicNotice {
  createdAt: string;
  createdBy: string;
  endedAt: string | null;
  endedBy: string | null;
}
