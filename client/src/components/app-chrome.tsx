import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";

const routeLabels: Record<string, string> = {
  dashboard: "Scenes", studio: "Studio", projects: "Projects", settings: "Settings",
  queue: "Render queue", apps: "Apps", files: "Files", tasks: "Tasks", voice: "Voice", draw: "Draw", admin: "Operations",
};

/** The existing route determines the breadcrumb; no second navigation registry. */
export function AppBreadcrumb() {
  const [location] = useLocation();
  const section = location.split("/")[1];
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap min-w-0">
        <BreadcrumbItem className="hidden lg:inline-flex">
          <BreadcrumbLink asChild><Link href="/dashboard">Scenographist</Link></BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator className="hidden lg:block" />
        <BreadcrumbItem className="min-w-0"><BreadcrumbPage className="truncate">{routeLabels[section] ?? "Workspace"}</BreadcrumbPage></BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function AppClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(timer); }, []);
  return <time className="hidden xl:block text-xs tabular-nums text-muted-foreground whitespace-nowrap" dateTime={now.toISOString()} aria-label="Local time">{new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" }).format(now)}</time>;
}

export function WorkspaceStatus() {
  return <footer aria-label="Workspace status" className="flex items-center justify-between gap-3 border-t bg-card px-4 py-1 text-xs text-muted-foreground shrink-0"><span>Signed in</span><span>Scene coordinates · m · Y up</span></footer>;
}
