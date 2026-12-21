import { useState, useEffect, useId, useRef } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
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
  Calendar,
  Shield,
  CreditCard,
  RefreshCw,
  Sparkles,
  Box,
  Users,
  Check,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { AccountIdentity } from "@/components/settings/account-identity";
import { StorageUsage } from "@/components/settings/storage-usage";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTheme } from "@/components/theme-provider";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { formatStripeUnitAmount } from "@/lib/stripe-amount";
import { useShortcut } from "@/lib/shortcuts";
import {
  BILLING_UNAVAILABLE_MESSAGE,
  currentTier,
  isBillingUnavailable,
  planAction,
  planActionMessage,
  priceForTier,
  runPlanAction,
  type BillingUser,
  type PlanAction,
  type PlanTier,
  type StripeProduct,
} from "@/lib/plan-checkout";
import { ApiTokensPanel } from "@/components/live-link/api-tokens-panel";

type SettingsTab = "account" | "appearance" | "behavior" | "data";

const tabs: { id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "account", label: "Account", icon: User },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "behavior", label: "Behavior", icon: Settings2 },
  { id: "data", label: "Data Controls", icon: Database },
];


const languages = [
  { code: "en", name: "English", native: "English" },
  { code: "es", name: "Spanish", native: "Español" },
  { code: "fr", name: "French", native: "Français" },
  { code: "de", name: "German", native: "Deutsch" },
  { code: "it", name: "Italian", native: "Italiano" },
  { code: "pt", name: "Portuguese", native: "Português" },
  { code: "zh", name: "Chinese", native: "中文" },
  { code: "ja", name: "Japanese", native: "日本語" },
  { code: "ko", name: "Korean", native: "한국어" },
  { code: "ar", name: "Arabic", native: "العربية" },
];

interface CreditBalance {
  status: "funded" | "unfunded";
  unit: "microcredits";
  available: number | null;
  reserved: number | null;
  spent: number | null;
}

function creditAmount(microcredits: number | null) {
  if (microcredits === null) return "Unavailable";
  const digits = String(microcredits).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return `${digits.slice(0, -6)}${fraction ? "." + fraction : ""}`;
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
  </section>;
}

const plans: Array<{ id: PlanTier; name: string; description: string; icon: typeof Sparkles; features: string[]; popular?: boolean }> = [
  {
    id: "concept",
    name: "Concept",
    description: "For exploring and experimenting",
    icon: Sparkles,
    features: [
      "Manual scene editing",
      "Generation subject to workspace availability",
      "Limited CAD exports",
      "Community support",
    ],
  },
  {
    id: "studio",
    name: "Studio",
    description: "For professional designers",
    icon: Box,
    features: [
      "High-fidelity images",
      "SD video where available",
      "Full CAD export suite",
      "Priority support",
      "Advanced rendering",
    ],
    popular: true,
  },
  {
    id: "production",
    name: "Production",
    description: "For teams and studios",
    icon: Users,
    features: [
      "Everything in Studio",
      "Team collaboration",
      "Custom integrations",
      "Dedicated support",
    ],
  },
];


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
  
  const [wrapLongLines, setWrapLongLines] = useState(false);
  const [showConversationPreviews, setShowConversationPreviews] = useState(true);
  const [enableStarryBackground, setEnableStarryBackground] = useState(true);
  const [improveModel, setImproveModel] = useState(false);
  const [personalizeWithHistory, setPersonalizeWithHistory] = useState(false);
  const [allowChatSharing, setAllowChatSharing] = useState(true);
  const [interfaceDensity, setInterfaceDensity] = useState<"compact" | "default" | "comfortable">("default");
  const [selectedLanguage, setSelectedLanguage] = useState("en");
  const { user, isLoading: authLoading } = useAuth();
  const billingUser = (user ?? null) as BillingUser | null;
  const currentPlan = currentTier(billingUser);
  const products = useQuery<{ data: StripeProduct[] }>({ queryKey: ["/api/stripe/products"], retry: false });
  const stripeProducts = products.data?.data ?? [];
  const planMutation = useMutation({
    mutationFn: (action: PlanAction) => runPlanAction(action),
    onError: () =>
      toast({
        title: "Stripe could not be opened",
        description: "Check billing status before starting another checkout.",
        variant: "destructive",
      }),
  });

  useEffect(() => {
    const storedLanguage = localStorage.getItem("language");
    
    if (storedLanguage) {
      setSelectedLanguage(storedLanguage);
    }
    
    // Colour overrides were removed (house rules: mint is fixed). Clear any
    // value an earlier version stored so it cannot linger.
    for (const key of ["color-preset", "custom-primary", "custom-accent"]) localStorage.removeItem(key);
    document.documentElement.style.removeProperty("--primary");
    document.documentElement.style.removeProperty("--accent");
  }, []);

  const resetToDefaults = () => {
    setTheme("dark");
    setInterfaceDensity("default");
    setWrapLongLines(false);
    setShowConversationPreviews(true);
    setEnableStarryBackground(true);
    toast({ title: "Reset complete", description: "Appearance is back to the defaults." });
  };

  const handleClose = () => {
    setOpen(false);
    setTimeout(() => setLocation("/dashboard"), 150);
  };


  const handleLanguageChange = (code: string) => {
    setSelectedLanguage(code);
    localStorage.setItem("language", code);
    const lang = languages.find(l => l.code === code);
    toast({
      title: "Language Updated",
      description: `Language changed to ${lang?.name || code}`,
    });
  };

  /** The price line for a plan: Stripe's monthly price, or "Free" for Concept without one. */
  const planPrice = (planId: PlanTier) => {
    const price = priceForTier(stripeProducts, planId);
    if (planId === "concept" && (!price || price.unit_amount === 0)) return "Free";
    if (products.isLoading) return "Loading price";
    return price ? `${formatStripeUnitAmount(price.unit_amount, price.currency)}/mo` : "Price unavailable";
  };
  const planButton = (planId: PlanTier, action: PlanAction) => {
    switch (action.kind) {
      case "current":
        return "Current Plan";
      case "portal":
        return planId === "concept" ? "Downgrade in billing" : "Change in billing";
      case "checkout":
        return "Upgrade";
      case "pending":
        return "Confirming payment…";
      default:
        return products.isLoading ? "Loading…" : "Unavailable";
    }
  };
  const handleUpgradePlan = (planId: PlanTier) => {
    const plan = plans.find((p) => p.id === planId)!;
    const action = planAction(billingUser, planId, stripeProducts);
    const message = planActionMessage(action, plan.name);
    if (message) {
      toast({ title: `${plan.name} plan`, description: message });
      return;
    }
    planMutation.mutate(action);
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case "account":
        return (
          <div className="space-y-6">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <AccountIdentity user={user} isLoading={authLoading} />
              <Button variant="outline" data-testid="button-manage-account">
                Manage
              </Button>
            </div>
            
            <Separator />
            
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-muted-foreground" />
                <Label className="text-base font-medium">Subscription Plans</Label>
              </div>
              {isBillingUnavailable(products.error) && (
                <p className="text-sm text-muted-foreground" role="status" data-testid="billing-unavailable">
                  {BILLING_UNAVAILABLE_MESSAGE}
                </p>
              )}
              
              <div className="grid gap-4">
                {plans.map((plan) => {
                  const Icon = plan.icon;
                  const isCurrentPlan = plan.id === currentPlan;
                  const action = planAction(billingUser, plan.id, stripeProducts);
                  const label = planButton(plan.id, action);
                  return (
                    <div
                      key={plan.id}
                      className={`relative rounded-lg border p-4 ${
                        isCurrentPlan ? "border-primary bg-primary/5" : ""
                      }`}
                      data-testid={`plan-card-${plan.id}`}
                    >
                      {plan.popular && (
                        <Badge className="absolute -top-2 right-4" data-testid="badge-popular">
                          Popular
                        </Badge>
                      )}
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="flex items-start gap-3">
                          <div className="rounded-lg bg-muted p-2">
                            <Icon className="h-5 w-5" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="font-semibold">{plan.name}</h3>
                              {isCurrentPlan && (
                                <Badge variant="outline" className="text-xs">
                                  Current
                                </Badge>
                              )}
                            </div>
                            <p className="text-sm text-muted-foreground">{plan.description}</p>
                            <p className="text-lg font-bold mt-1" data-testid={`text-plan-price-${plan.id}`}>{planPrice(plan.id)}</p>
                          </div>
                        </div>
                        <Button
                          variant={isCurrentPlan ? "outline" : "default"}
                          disabled={
                            isCurrentPlan ||
                            // Stay disabled once Stripe is opening, so a second click cannot start another session.
                            planMutation.isPending ||
                            planMutation.isSuccess ||
                            action.kind === "unavailable" ||
                            action.kind === "pending"
                          }
                          onClick={() => handleUpgradePlan(plan.id)}
                          aria-label={`${label} – ${plan.name} plan`}
                          data-testid={`button-plan-${plan.id}`}
                        >
                          {label}
                        </Button>
                      </div>
                      <div className="mt-4 grid sm:grid-cols-2 gap-2">
                        {plan.features.map((feature, idx) => (
                          <div key={idx} className="flex items-center gap-2 text-sm text-muted-foreground">
                            <Check className="h-3 w-3 text-primary" />
                            {feature}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              {products.isError && (
                <p className="text-sm text-muted-foreground" role="status">
                  Prices could not be loaded from Stripe.
                </p>
              )}
            </div>
            
            <Separator />

            <WorkspaceCredits />

            <Separator />

            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <CreditCard className="h-5 w-5 text-muted-foreground" />
                <div>
                  <span className="font-medium">Billing & Payment</span>
                  <p className="text-sm text-muted-foreground">
                    {billingUser?.stripeCustomerId
                      ? "Manage payment methods and invoices"
                      : "Available after your first subscription"}
                  </p>
                </div>
              </div>
              <Button
                variant="outline"
                disabled={!billingUser?.stripeCustomerId || planMutation.isPending || planMutation.isSuccess}
                onClick={() => planMutation.mutate({ kind: "portal" })}
                data-testid="button-manage-billing"
              >
                Manage
              </Button>
            </div>
            
            <Separator />
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <Languages className="h-5 w-5 text-muted-foreground" />
                <span>Language</span>
              </div>
              <Select value={selectedLanguage} onValueChange={handleLanguageChange}>
                <SelectTrigger className="w-48" data-testid="select-language">
                  <SelectValue placeholder="Select language" />
                </SelectTrigger>
                <SelectContent>
                  {languages.map((lang) => (
                    <SelectItem 
                      key={lang.code} 
                      value={lang.code}
                      data-testid={`select-language-${lang.code}`}
                    >
                      <span className="flex items-center gap-2">
                        {lang.name} <span className="text-muted-foreground">({lang.native})</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <Calendar className="h-5 w-5 text-muted-foreground" />
                <span>Birth Year</span>
              </div>
              <Button variant="outline" data-testid="button-change-birthyear">
                Change
              </Button>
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

            <div className="space-y-3">
              <Label className="text-base font-medium">Interface Density</Label>
              <div className="grid grid-cols-3 gap-2">
                <Button 
                  variant={interfaceDensity === "compact" ? "default" : "outline"} 
                  className="justify-center"
                  onClick={() => setInterfaceDensity("compact")}
                  data-testid="button-density-compact"
                >
                  Compact
                </Button>
                <Button 
                  variant={interfaceDensity === "default" ? "default" : "outline"} 
                  className="justify-center"
                  onClick={() => setInterfaceDensity("default")}
                  data-testid="button-density-default"
                >
                  Default
                </Button>
                <Button 
                  variant={interfaceDensity === "comfortable" ? "default" : "outline"} 
                  className="justify-center"
                  onClick={() => setInterfaceDensity("comfortable")}
                  data-testid="button-density-comfortable"
                >
                  Comfortable
                </Button>
              </div>
            </div>
            
            <Separator />
            
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="font-medium">Wrap Long Lines For Code Blocks By Default</p>
              </div>
              <Switch
                checked={wrapLongLines}
                onCheckedChange={setWrapLongLines}
                data-testid="switch-wrap-lines"
              />
            </div>
            
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="font-medium">Show Conversation Previews in History</p>
              </div>
              <Switch
                checked={showConversationPreviews}
                onCheckedChange={setShowConversationPreviews}
                data-testid="switch-conversation-previews"
              />
            </div>
            
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="font-medium">Enable Starry Background</p>
              </div>
              <Switch
                checked={enableStarryBackground}
                onCheckedChange={setEnableStarryBackground}
                data-testid="switch-starry-background"
              />
            </div>
            
            <Separator />
            
            <Button 
              variant="outline" 
              className="w-full gap-2"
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
          <div className="space-y-6">
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 pr-4">
                <p className="font-medium">Improve the Model</p>
                <p className="text-sm text-muted-foreground mt-1">
                  By allowing your data to be used for training our models, you help enhance your own experience and improve the quality of the model for all users.
                </p>
              </div>
              <Switch
                checked={improveModel}
                onCheckedChange={setImproveModel}
                data-testid="switch-improve-model"
              />
            </div>
            
            <Separator />
            
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 pr-4">
                <p className="font-medium">Personalize with your conversation history</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Allow Scenographist to remember details from your previous conversations. You can delete individual conversations to forget the associated details.
                </p>
              </div>
              <Switch
                checked={personalizeWithHistory}
                onCheckedChange={setPersonalizeWithHistory}
                data-testid="switch-personalize-history"
              />
            </div>
            
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 pr-4">
                <p className="font-medium">Allow chat link sharing</p>
              </div>
              <Switch
                checked={allowChatSharing}
                onCheckedChange={setAllowChatSharing}
                data-testid="switch-chat-sharing"
              />
            </div>
          </div>
        );
        
      case "data":
        return (
          <div className="space-y-6">
            <ApiTokensPanel />

            <StorageUsage />
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex-1 min-w-0">
                <p className="font-medium">See Files and Assets</p>
                <p className="text-sm text-muted-foreground">
                  See all the files and assets you have uploaded. You can also delete them here.
                </p>
              </div>
              <Button variant="outline" data-testid="button-manage-files">
                Manage
              </Button>
            </div>
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex-1 min-w-0">
                <p className="font-medium">See Shared Links</p>
                <p className="text-sm text-muted-foreground">
                  See all the shared links you have created. You can also delete them and revoke access here.
                </p>
              </div>
              <Button variant="outline" data-testid="button-manage-links">
                Manage
              </Button>
            </div>
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex-1 min-w-0">
                <p className="font-medium">See Deleted Conversations</p>
                <p className="text-sm text-muted-foreground">
                  View and restore conversations that you have deleted. Deleted conversations are permanently removed after 30 days.
                </p>
              </div>
              <Button variant="outline" data-testid="button-manage-deleted">
                Manage
              </Button>
            </div>
            
            <Separator />
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex-1 min-w-0">
                <p className="font-medium">Clear Cache</p>
                <p className="text-sm text-muted-foreground">
                  Clear the local cache and application state on your device.
                </p>
              </div>
              <Button variant="outline" data-testid="button-clear-cache">
                Clear
              </Button>
            </div>
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex-1 min-w-0">
                <p className="font-medium">Export Account Data</p>
                <p className="text-sm text-muted-foreground">
                  You can download all data associated with your account below.
                </p>
              </div>
              <Button variant="outline" data-testid="button-export-data">
                Export
              </Button>
            </div>
            
            <Separator />
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex-1 min-w-0">
                <p className="font-medium">Delete All Conversations</p>
                <p className="text-sm text-muted-foreground">
                  Delete all of your conversation data.
                </p>
              </div>
              <Button variant="outline" data-testid="button-delete-conversations">
                Delete
              </Button>
            </div>
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-destructive">Delete Account</p>
                <p className="text-sm text-muted-foreground">
                  Permanently delete your account and associated data. Deletions are immediate and cannot be undone.
                </p>
              </div>
              <Button variant="destructive" data-testid="button-delete-account">
                Delete
              </Button>
            </div>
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
              onClick={handleClose}
              aria-label="Close settings"
              data-testid="button-close-settings"
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
          
          <ScrollArea className="flex-1 min-h-0 p-4 sm:p-6">
            {renderTabContent()}
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
  );
}
