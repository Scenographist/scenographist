import { useQuery } from "@tanstack/react-query";
import { SupportSummary } from "@/components/support-summary";
import { Button } from "@/components/ui/button";
import { publicRelease, type ReleaseRecord } from "@shared/release";

/** A release record, or one with nothing known when it cannot be read. */
const read = (path: string, component: ReleaseRecord["component"]) =>
  fetch(path, { cache: "no-store", signal: AbortSignal.timeout(3000) })
    .then(async (r) => publicRelease(r.ok ? ((await r.json()) as { release?: unknown }).release : null, component))
    .catch(() => publicRelease(null, component));

function ReleaseLine({ release }: { release: ReleaseRecord }) {
  if (!release.revision) return <>Not known</>;
  return (
    <>
      <span className="font-mono" title={release.revision}>{release.revision.slice(0, 7)}</span>
      {release.builtAt && (
        <>
          {" · built "}
          <time dateTime={release.builtAt}>
            {new Date(release.builtAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
          </time>
        </>
      )}
    </>
  );
}

/** Settings → App version: the release of this page and of the server, and whether they are the same. */
export function AppVersion() {
  const { data, isFetching, refetch } = useQuery({
    queryKey: ["app-version"],
    queryFn: async () => {
      const [app, server] = await Promise.all([read("/release.json", "frontend"), read("/api/release", "api")]);
      return { app, server };
    },
    staleTime: 0,
    // Offline, the answer is "Not known" instead of a wait without end.
    networkMode: "always",
  });

  // /release.json describes the newest app. It describes this page only when it
  // names the build this page was loaded from.
  const pageBuild = document.querySelector<HTMLMetaElement>('meta[name="scenographist-build"]')?.content;
  const newest = data?.app;
  const outdated = !!pageBuild && !!newest?.artifactId && newest.artifactId !== pageBuild;
  const app = newest && pageBuild && newest.artifactId === pageBuild ? newest : publicRelease(null, "frontend");
  const server = data?.server ?? publicRelease(null, "api");
  const known = !!app.revision && !!server.revision;

  return (
    <div className="space-y-4" data-testid="settings-app-version">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm [overflow-wrap:anywhere]">
        <dt className="text-muted-foreground">App</dt>
        <dd data-testid="app-version-app">{data ? <ReleaseLine release={app} /> : "Checking…"}</dd>
        <dt className="text-muted-foreground">Server</dt>
        <dd data-testid="app-version-server">{data ? <ReleaseLine release={server} /> : "Checking…"}</dd>
        <dt className="text-muted-foreground">Both</dt>
        <dd data-testid="app-version-both">
          <span role="status">
            {!data ? "Checking…" : !known ? "Not known" : app.revision === server.revision ? "Same release" : "Different releases"}
          </span>
        </dd>
      </dl>
      {outdated && <p className="text-sm">This page is from a different release than the app on the server now. Reload the page to get that one.</p>}
      <div className="flex flex-wrap items-start gap-2">
        {/* aria-disabled, not disabled, so focus stays on the button while it checks. */}
        <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8 aria-disabled:cursor-default aria-disabled:opacity-50"
          aria-disabled={isFetching || undefined} onClick={() => { if (!isFetching) void refetch(); }}>
          {isFetching ? "Checking…" : "Check again"}
        </Button>
        {/* The summary keeps the revision it is given, so it waits for the first check. */}
        {data && <SupportSummary step="app-version" appRevision={app.revision} />}
      </div>
    </div>
  );
}
