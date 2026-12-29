import { useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Sun,
  Moon,
  Monitor,
  Languages,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { AccountIdentity } from "@/components/settings/account-identity";
import { AppVersion } from "@/components/settings/app-version";
import { StorageUsage } from "@/components/settings/storage-usage";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useTheme } from "@/components/theme-provider";
import { useToast } from "@/hooks/use-toast";
import { creditAmount } from "@/lib/credits";
import { useAuth } from "@/hooks/use-auth";
import { PlanChooser } from "@/components/billing/plan-chooser";
import { useShortcut } from "@/lib/shortcuts";
import { ApiTokensPanel } from "@/components/live-link/api-tokens-panel";

type SectionId = "plan" | "connections" | "preferences" | "data" | "version";

/** `was` keeps the older names findable in Commands. */
const sections: { id: SectionId; label: string; was?: string }[] = [
  { id: "plan", label: "Plan and tokens", was: "account" },
  { id: "connections", label: "Connections", was: "live link tokens" },
  { id: "preferences", label: "Preferences", was: "appearance, language" },
  { id: "data", label: "Files and data", was: "data controls" },
  { id: "version", label: "App version" },
];

/** Bring a section to the top and put the keyboard on its heading. */
function goToSection(id: SectionId) {
  const heading = document.getElementById(`settings-${id}`);
  heading?.focus({ preventScroll: true });
  heading?.closest("section")?.scrollIntoView({ block: "start" });
}

interface CreditBalance {
  status: "funded" | "unfunded";
  unit: "microcredits";
  available: number | null;
  reserved: number | null;
  spent: number | null;
  /** Requests whose outcome is unknown. Their credits stay reserved. */
  held?: { count: number };
}

function WorkspaceCredits() {
  const balance = useQuery<CreditBalance>({ queryKey: ["/api/billing/credits"], retry: false });
  return <section className="space-y-2 py-2" aria-labelledby="workspace-credit-heading">
    <h3 className="font-medium" id="workspace-credit-heading">Workspace credits</h3>
    {balance.isPending && <p role="status" className="text-sm text-muted-foreground">Loading balance…</p>}
    {balance.isError && <p role="status" className="text-sm text-muted-foreground">Credit balance is unavailable.</p>}
    {balance.data?.status === "unfunded" && <p className="text-sm text-muted-foreground">No credit balance is funded for this workspace. Manual scene editing is available.</p>}
    {balance.data?.status === "funded" && <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm tabular-nums">
      <div><dt>Available</dt><dd>{creditAmount(balance.data.available)}</dd></div>
      <div><dt>Reserved</dt><dd>{creditAmount(balance.data.reserved)}</dd></div>
      <div><dt>Spent</dt><dd>{creditAmount(balance.data.spent)}</dd></div>
    </dl>}
    {!!balance.data?.held?.count && <p className="text-sm text-muted-foreground" data-testid="text-held-credits">
      {balance.data.held.count === 1 ? "1 request" : `${balance.data.held.count} requests`} did not finish. We do not know the outcome, so the credits stay reserved until it is checked. If a result could not be put in its scene, they can also go back by themselves after 7 days. Nothing runs again.
    </p>}
  </section>;
}

/** 44 px on phones, the compact size from 640 px. */
const touch = "min-h-11 sm:min-h-9";

/** A setting that lives on another screen: what it does there, and the way to it. */
function Destination({ title, href, action, testId, children }: { title: string; href: string; action: string; testId: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 flex-wrap">
      <div className="min-w-0 flex-1 basis-40">
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
      <Button asChild variant="outline" className={touch}>
        <Link href={href} data-testid={testId}>{action}</Link>
      </Button>
    </div>
  );
}

/** Something a person may look for here that the app cannot do: words, never a control. */
function Unavailable({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <p className="font-medium">{title}</p>
      <p className="text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

/** Each section is also a palette command (⌘K). */
function SectionCommand({ id, label, was }: { id: SectionId; label: string; was?: string }) {
  const go = useRef(() => goToSection(id)).current;
  useShortcut({ id: `settings-section-${id}`, key: "", label: `Settings: ${label}${was ? ` (${was})` : ""}`, group: "Settings", run: go });
  return null;
}

function Section({ id, className = "", children }: { id: SectionId; className?: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby={`settings-${id}`}
      className={`min-w-0 scroll-mt-4 space-y-6 rounded-lg border bg-card p-4 sm:p-5 ${className}`}
      data-testid={`settings-section-${id}`}
    >
      <h2 id={`settings-${id}`} tabIndex={-1} className="font-medium">{sections.find((s) => s.id === id)!.label}</h2>
      {children}
    </section>
  );
}

export default function SettingsPage() {
  const { theme, setTheme } = useTheme();
  const { toast } = useToast();
  const { user, isLoading: authLoading, logout, isLoggingOut } = useAuth();

  useEffect(() => {
    // Language never changed anything on screen: clear the choice an earlier version stored.
    localStorage.removeItem("language");

    // Colour overrides were removed (house rules: mint is fixed). Clear any
    // value an earlier version stored so it cannot linger.
    for (const key of ["color-preset", "custom-primary", "custom-accent"]) localStorage.removeItem(key);
    document.documentElement.style.removeProperty("--primary");
    document.documentElement.style.removeProperty("--accent");
  }, []);

  const resetToDefaults = () => {
    setTheme("dark");
    toast({ title: "Reset complete", description: "The theme is Dark again." });
  };

  return (
    <div className="flex-1 overflow-y-auto large-text:[overflow-wrap:anywhere]" data-testid="settings-page">
      {sections.map((section) => <SectionCommand key={section.id} {...section} />)}
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 md:py-8">
        <header className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <h1 className="font-serif text-3xl sm:flex-1">Settings</h1>
          <AccountIdentity user={user} isLoading={authLoading} />
          <Button
            variant="outline"
            className={touch}
            disabled={isLoggingOut}
            onClick={() => logout(undefined, {
              onError: () => toast({ title: "Could not sign out", description: "Check your connection and try again.", variant: "destructive" }),
            })}
            data-testid="button-settings-signout"
          >
            Sign out
          </Button>
        </header>

        {/* On a phone the sections make one long column, so each is one tap away (#154). */}
        <nav aria-label="Settings sections" className="flex flex-wrap gap-2 sm:hidden">
          {sections.map(({ id, label }) => (
            <Button key={id} variant="outline" className="h-auto min-h-11 whitespace-normal" onClick={() => goToSection(id)}>
              {label}
            </Button>
          ))}
        </nav>

        <div className="grid items-start gap-5 lg:grid-cols-2">
          <Section id="plan" className="lg:col-span-2">
            <PlanChooser className="grid gap-4 md:grid-cols-3" />
            <Separator />
            <div className="flex flex-wrap items-end justify-between gap-4">
              <WorkspaceCredits />
              <Button asChild variant="outline" className={touch}>
                <Link href="/settings/plans" data-testid="link-plans">See plans</Link>
              </Button>
            </div>
          </Section>

          <Section id="connections">
            <ApiTokensPanel />
            <Destination title="Apps" href="/apps" action="Open Apps" testId="link-apps">
              See which programs and file formats work with your scenes.
            </Destination>
          </Section>

          <Section id="preferences">
            <div className="space-y-3">
              <Label className="text-base font-medium">Theme</Label>
              <ToggleGroup 
                type="single" 
                value={theme}
                onValueChange={(value) => value && setTheme(value as "light" | "dark" | "system")}
                className="grid grid-cols-3 gap-3"
              >
                <ToggleGroupItem 
                  value="light" 
                  className="flex flex-col gap-1 h-auto py-3 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground no-default-hover-elevate no-default-active-elevate"
                  data-testid="button-theme-light"
                >
                  <Sun className="h-5 w-5" />
                  <span className="text-xs">Light</span>
                </ToggleGroupItem>
                <ToggleGroupItem 
                  value="dark"
                  className="flex flex-col gap-1 h-auto py-3 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground no-default-hover-elevate no-default-active-elevate"
                  data-testid="button-theme-dark"
                >
                  <Moon className="h-5 w-5" />
                  <span className="text-xs">Dark</span>
                </ToggleGroupItem>
                <ToggleGroupItem 
                  value="system"
                  className="flex flex-col gap-1 h-auto py-3 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground no-default-hover-elevate no-default-active-elevate"
                  data-testid="button-theme-system"
                >
                  <Monitor className="h-5 w-5" />
                  <span className="text-xs">System</span>
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
            
            <Separator />
            
            <div className="space-y-1">
              <Label className="text-base font-medium">Accent</Label>
              <p className="text-sm text-muted-foreground" data-testid="text-accent-rule">
                Mint marks the primary action and the current selection only. It is not configurable.
              </p>
            </div>

            <Separator />

            <Unavailable title="Units">
              Each scene keeps its own units. Change them in the scene, under Display units in the Advanced workspace.
            </Unavailable>

            <div className="flex items-center gap-3" data-testid="settings-language">
              <Languages className="h-5 w-5 text-muted-foreground" aria-hidden />
              <div>
                <p className="font-medium">Language</p>
                <p className="text-sm text-muted-foreground">English is the only language for now.</p>
              </div>
            </div>

            <Button 
              variant="outline" 
              className="w-full gap-2 min-h-11 sm:min-h-9"
              onClick={resetToDefaults}
              data-testid="button-reset-customization"
            >
              <RefreshCw className="h-4 w-4" />
              Reset to Defaults
            </Button>
          </Section>

          <Section id="data">
            <StorageUsage />

            <Destination title="Files" href="/files" action="Manage files" testId="link-manage-files">
              See, download and delete the files you uploaded, one project at a time.
            </Destination>

            <Destination title="Review links" href="/dashboard" action="Open Scenes" testId="link-manage-links">
              Each scene keeps its own review links. Open the scene and choose Share to see or revoke them.
            </Destination>

            <Destination title="Conversations" href="/projects" action="Open Projects" testId="link-manage-conversations">
              From a project, choose Open conversations. Delete conversation is there, under Project options. It is deleted at once and cannot be restored.
            </Destination>

            <Separator />

            <Unavailable title="Chat links">
              A conversation cannot be shared by link. To show work to someone, share a take from its scene.
            </Unavailable>

            <Unavailable title="Export account data">
              Exporting your whole account is not available in the app yet. Files download one at a time from Files, and scenes
              export from Studio.
            </Unavailable>

            <Unavailable title="Delete account">
              Deleting your account is not available in the app yet.
            </Unavailable>
          </Section>

          <Section id="version">
            <AppVersion />
          </Section>
        </div>
      </div>
    </div>
  );
}
