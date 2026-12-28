import { useState, useEffect, useId, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import {
  User,
  Palette,
  Settings2,
  Database,
  X,
  Sun,
  Moon,
  Monitor,
  Languages,
  Shield,
  RefreshCw,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { AccountIdentity } from "@/components/settings/account-identity";
import { StorageUsage } from "@/components/settings/storage-usage";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTheme } from "@/components/theme-provider";
import { useToast } from "@/hooks/use-toast";
import { creditAmount } from "@/lib/credits";
import { useAuth } from "@/hooks/use-auth";
import { PlanChooser } from "@/components/billing/plan-chooser";
import { useShortcut } from "@/lib/shortcuts";
import { ApiTokensPanel } from "@/components/live-link/api-tokens-panel";

type SettingsTab = "account" | "appearance" | "behavior" | "data";

const tabs: { id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "account", label: "Account", icon: User },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "behavior", label: "Behavior", icon: Settings2 },
  { id: "data", label: "Data Controls", icon: Database },
];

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
      {balance.data.held.count === 1 ? "1 request" : `${balance.data.held.count} requests`} did not finish. We do not know the outcome, so the credits stay reserved until it is checked. Nothing runs again.
    </p>}
  </section>;
}

/** 44 px on phones, the compact size from 640 px. */
const touch = "min-h-11 sm:min-h-9";

/** A setting that lives on another screen: what it does there, and the way to it. */
function Destination({ title, href, action, testId, children }: { title: string; href: string; action: string; testId: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 flex-wrap">
      <div className="flex-1 min-w-40">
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

/** Each section is also a palette command (⌘K), so the chooser has a keyboard alternative. */
function SectionCommand({ id, label, run }: { id: SettingsTab; label: string; run: (id: SettingsTab) => void }) {
  const latest = useRef(run);
  latest.current = run;
  const go = useRef(() => latest.current(id)).current;
  useShortcut({ id: `settings-section-${id}`, key: "", label: `Settings: ${label}`, group: "Settings", run: go });
  return null;
}

export default function SettingsPage() {
  const [, setLocation] = useLocation();
  const { theme, setTheme } = useTheme();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<SettingsTab>("account");
  const [open, setOpen] = useState(true);
  // Below 640 px the sections sit behind a labelled Section chooser (#154).
  const [chooserOpen, setChooserOpen] = useState(false);
  const chooser = useRef<HTMLButtonElement>(null);
  const sectionsId = useId();
  const activeIndex = tabs.findIndex((tab) => tab.id === activeTab);
  const chooseSection = (id: SettingsTab) => {
    setActiveTab(id);
    if (chooserOpen) {
      setChooserOpen(false);
      chooser.current?.focus();
    }
  };
  
  const { user, isLoading: authLoading } = useAuth();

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

  const handleClose = () => {
    setOpen(false);
    setTimeout(() => setLocation("/dashboard"), 150);
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case "account":
        return (
          <div className="space-y-6">
            <AccountIdentity user={user} isLoading={authLoading} />
            
            <Separator />
            
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Shield className="h-5 w-5 text-muted-foreground" />
                <Label className="text-base font-medium">Subscription Plans</Label>
                <Button asChild variant="outline" className={`ml-auto ${touch}`}>
                  <Link href="/settings/plans" data-testid="link-plans">See plans</Link>
                </Button>
              </div>
              <PlanChooser className="grid gap-4" />
            </div>
            
            <Separator />

            <WorkspaceCredits />

            <Separator />

            <div className="flex items-center gap-3" data-testid="settings-language">
              <Languages className="h-5 w-5 text-muted-foreground" aria-hidden />
              <div>
                <p className="font-medium">Language</p>
                <p className="text-sm text-muted-foreground">English is the only language for now.</p>
              </div>
            </div>
          </div>
        );
        
      case "appearance":
        return (
          <div className="space-y-6">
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

            <Button 
              variant="outline" 
              className="w-full gap-2 min-h-11 sm:min-h-9"
              onClick={resetToDefaults}
              data-testid="button-reset-customization"
            >
              <RefreshCw className="h-4 w-4" />
              Reset to Defaults
            </Button>
          </div>
        );
        
      case "behavior":
        return (
          <div className="space-y-6" data-testid="settings-behavior">
            <div className="space-y-1">
              <p className="font-medium">No behavior settings yet</p>
              <p className="text-sm text-muted-foreground">
                Switches for model training, personalization from your conversations and chat link sharing were shown here
                before. They never saved a choice, so they were removed.
              </p>
            </div>
            <Unavailable title="Chat links">
              A conversation cannot be shared by link. To show work to someone, share a take from its scene.
            </Unavailable>
          </div>
        );
        
      case "data":
        return (
          <div className="space-y-6">
            <ApiTokensPanel />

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

            <Unavailable title="Export account data">
              Exporting your whole account is not available in the app yet. Files download one at a time from Files, and scenes
              export from Studio.
            </Unavailable>

            <Unavailable title="Delete account">
              Deleting your account is not available in the app yet.
            </Unavailable>
          </div>
        );
        
      default:
        return null;
    }
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && handleClose()}>
      <DialogContent 
        className="max-w-3xl max-h-[80vh] p-0 gap-0 flex flex-col sm:flex-row overflow-hidden [&>button]:hidden"
        data-testid="settings-modal"
        onEscapeKeyDown={(event) => {
          // Esc first closes the open Section chooser and returns focus to it.
          if (!chooserOpen) return;
          event.preventDefault();
          setChooserOpen(false);
          chooser.current?.focus();
        }}
      >
        {tabs.map((tab) => <SectionCommand key={tab.id} id={tab.id} label={tab.label} run={chooseSection} />)}
        <div className="sm:w-56 border-b sm:border-b-0 sm:border-r bg-muted/30 p-3 sm:p-4 shrink-0">
          <DialogHeader className="mb-3 sm:mb-6">
            <DialogTitle className="font-serif text-2xl px-2">Settings</DialogTitle>
            <DialogDescription className="sr-only">
              Configure your account, appearance, behavior, and data preferences
            </DialogDescription>
          </DialogHeader>
          {/* On phones a labelled Section chooser names the current section and
              opens the full list; at 640 px and wider the list is always shown.
              Nothing runs past a 320 px screen and the current section is
              always named on screen (#154). */}
          <Button
            ref={chooser}
            variant="outline"
            className="sm:hidden w-full h-auto min-h-11 justify-between gap-2 font-mono text-xs"
            aria-expanded={chooserOpen}
            aria-controls={sectionsId}
            onClick={() => setChooserOpen((value) => !value)}
            data-testid="settings-section-chooser"
          >
            <span className="flex min-w-0 flex-col items-start text-left">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Section</span>
              <span className="truncate max-w-full text-foreground">{tabs[activeIndex].label}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
              {activeIndex + 1} of {tabs.length}
              <ChevronDown className={`h-4 w-4 transition-transform ${chooserOpen ? "rotate-180" : ""}`} aria-hidden />
            </span>
          </Button>
          <nav
            id={sectionsId}
            aria-label="Settings sections"
            className={`${chooserOpen ? "grid" : "hidden"} mt-2 grid-cols-1 gap-1 sm:mt-0 sm:block sm:space-y-1`}
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const current = activeTab === tab.id;
              return (
                <Button
                  key={tab.id}
                  variant={current ? "secondary" : "ghost"}
                  className="w-full min-w-0 h-auto min-h-11 sm:min-h-9 whitespace-normal text-left justify-start gap-2"
                  aria-current={current ? "page" : undefined}
                  onClick={() => chooseSection(tab.id)}
                  data-testid={`tab-${tab.id}`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1 min-w-0">{tab.label}</span>
                  {/* The current section is named in words, not by colour alone. */}
                  {current && <span className="sm:hidden font-mono text-[11px] text-muted-foreground" aria-hidden>Current</span>}
                </Button>
              );
            })}
          </nav>
        </div>
        
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="flex items-center justify-end p-4 border-b">
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 sm:h-9 sm:w-9"
              onClick={handleClose}
              aria-label="Close settings"
              data-testid="button-close-settings"
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
          
          <ScrollArea className="flex-1 min-h-0 p-4 sm:p-6 large-text:[&_[data-radix-scroll-area-viewport]>div]:!block large-text:[overflow-wrap:anywhere]">
            {renderTabContent()}
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
  );
}
