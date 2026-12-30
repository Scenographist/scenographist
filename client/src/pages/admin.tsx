// Operations console (#129). The server decides who may see it
// (#126); this page shows what /api/admin/* returns, or that access was denied.
import { useCallback, useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { AccessDenied } from "@/components/admin/parts";
import { AuditView } from "@/components/admin/audit";
import { CreditsView } from "@/components/admin/credits";
import { FleetView } from "@/components/admin/fleet";
import { GrantsView } from "@/components/admin/grants";
import { IncidentView, incidentReturn } from "@/components/admin/incident";
import { NoticesView } from "@/components/admin/notices";
import { SwitchesView } from "@/components/admin/switches";
import { OverviewView } from "@/components/admin/overview";
import { cn } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";

const VIEWS = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/fleet", label: "Fleet" },
  { href: "/admin/notices", label: "Notices" },
  { href: "/admin/switches", label: "Switches" },
  { href: "/admin/audit", label: "Audit history" },
  { href: "/admin/grants", label: "Grants" },
  { href: "/admin/credits", label: "Held credits" },
] as const;

function decode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export default function AdminPage() {
  const [location] = useLocation();
  const client = useQueryClient();
  // Once the server refuses, nothing else is requested or rendered.
  const [denied, setDenied] = useState(false);
  // Whether keyboard focus was inside the console when the server refused it.
  const [focusDenied, setFocusDenied] = useState(false);
  const onDenied = useCallback(() => {
    const active = document.activeElement;
    setFocusDenied(!!active && active !== document.body && !!document.querySelector("[data-testid=admin-page]")?.contains(active));
    setDenied(true);
    // The role hint may belong to an expired/revoked session or another tab.
    // Refresh it after the authoritative refusal so shell links/commands agree.
    void client.invalidateQueries({ queryKey: ["/api/auth/user"] });
  }, [client]);
  const path = location.replace(/\/+$/, "") || "/";
  const incident = /^\/admin\/incidents\/([^/]+)$/.exec(path);
  // wouter's location has been through decodeURI, which turns "%25" into "%"
  // but leaves "%2F" and "%23" encoded, so an id holding "%" cannot be decoded
  // from it. The id is read from the address as written instead.
  const rawIncident = /^\/admin\/incidents\/([^/]+)\/*$/.exec(window.location.pathname);
  const current = incident ? "/admin" : path;
  // The overview returns focus to an incident link only when it is reached
  // straight from that incident; another view in between ends that return.
  useEffect(() => {
    if (!incident && path !== "/admin") incidentReturn.id = null;
  }, [incident, path]);

  return (
    <div className="flex-1 overflow-auto" data-testid="admin-page">
      <div className="mx-auto w-full max-w-[1400px] space-y-4 p-4 font-mono">
        <h1 className="font-serif text-2xl">Operations</h1>
        {denied ? (
          <AccessDenied takeFocus={focusDenied} />
        ) : (
          <>
            <nav aria-label="Operations views" className="flex flex-wrap gap-1 border-b">
              {VIEWS.map((view) => (
                <Link
                  key={view.href}
                  href={view.href}
                  aria-current={!incident && current === view.href ? "page" : undefined}
                  className={cn(
                    "-mb-px inline-flex min-h-8 items-center border-b-2 border-transparent px-3 text-xs text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring",
                    !incident && current === view.href && "border-primary text-foreground",
                  )}
                >
                  {view.label}
                </Link>
              ))}
            </nav>
            {incident ? (
              <IncidentView correlationId={decode(rawIncident?.[1] ?? incident[1])} onDenied={onDenied} />
            ) : path === "/admin" ? (
              <OverviewView onDenied={onDenied} />
            ) : path === "/admin/fleet" ? (
              <FleetView onDenied={onDenied} />
            ) : path === "/admin/notices" ? (
              <NoticesView onDenied={onDenied} />
            ) : path === "/admin/switches" ? (
              <SwitchesView onDenied={onDenied} />
            ) : path === "/admin/audit" ? (
              <AuditView onDenied={onDenied} />
            ) : path === "/admin/grants" ? (
              <GrantsView onDenied={onDenied} />
            ) : path === "/admin/credits" ? (
              <CreditsView onDenied={onDenied} />
            ) : (
              <p className="text-xs text-muted-foreground">
                This operations view does not exist.{" "}
                <Link href="/admin" className="underline underline-offset-2">
                  Open the overview
                </Link>
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
