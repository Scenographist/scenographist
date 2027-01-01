// What the operator says about the service (#1323): incidents and planned
// maintenance, on every signed-in page, the sign-in page and where the account
// could not be checked. Asked again every 30 s while the tab
// is visible, so a new or ended notice shows within a minute.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Info, TriangleAlert, Wrench, X } from "lucide-react";
import { noticesResponseSchema, type NoticeSeverity, type PublicNotice } from "@shared/service-notice";

const KIND: Record<NoticeSeverity, { word: string; Icon: typeof Info }> = {
  outage: { word: "Outage", Icon: CircleAlert },
  degraded: { word: "Problem", Icon: TriangleAlert },
  maintenance: { word: "Maintenance", Icon: Wrench },
  info: { word: "Notice", Icon: Info },
};
const REFRESH_MS = 30_000;

/** Local date and time with the zone, since customers are in several. */
const when = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));

function period({ startsAt, endsAt }: PublicNotice) {
  if (Date.parse(startsAt) > Date.now()) return endsAt ? `${when(startsAt)} to ${when(endsAt)}` : `From ${when(startsAt)}`;
  return endsAt ? `Until ${when(endsAt)}` : `Since ${when(startsAt)}`;
}

export function ServiceNotices() {
  const { data } = useQuery({
    queryKey: ["/api/notices"],
    queryFn: async ({ signal }) => {
      // Past the browser's cache, so that whoever posts a notice sees it at once.
      const res = await fetch("/api/notices", { signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return noticesResponseSchema.parse(await res.json()).notices;
    },
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
    staleTime: REFRESH_MS / 2,
    // A failed read keeps what was last shown; the next one is 30 s away.
    retry: false,
  });
  const [hidden, setHidden] = useState<string[]>([]);
  const shown = (data ?? []).filter((notice) => !hidden.includes(notice.id));
  return (
    <section aria-label="Service notices" aria-live="polite" className="shrink-0 empty:hidden" data-testid="service-notices">
      {shown.map((notice) => {
        const { word, Icon } = KIND[notice.severity];
        return (
          <div key={notice.id} className="flex items-start gap-2 border-b bg-card px-4 py-1 text-xs" data-testid="service-notice" data-severity={notice.severity}>
            <Icon className="mt-1 h-3.5 w-3.5 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1 break-words py-0.5">
              <strong className="font-semibold">{word}, {notice.area}:</strong> {notice.body}{" "}
              <span className="text-muted-foreground">{period(notice)}</span>
            </p>
            <button
              type="button"
              onClick={() => setHidden((ids) => [...ids, notice.id])}
              aria-label={`Hide notice: ${notice.area}`}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:min-h-6 md:min-w-6"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        );
      })}
    </section>
  );
}
