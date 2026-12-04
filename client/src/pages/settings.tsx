import { useState, useEffect } from "react";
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
  HardDrive,
  RefreshCw,
  Sparkles,
  Box,
  Users,
  Check,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Progress } from "@/components/ui/progress";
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
import { ApiTokensPanel } from "@/components/live-link/api-tokens-panel";

type SettingsTab = "account" | "appearance" | "behavior" | "data";

const tabs: { id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "account", label: "Account", icon: User },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "behavior", label: "Behavior", icon: Settings2 },
  { id: "data", label: "Data Controls", icon: Database },
];

const colorPresets = [
  { name: "Default Blue", primary: "217 91% 60%", accent: "174 72% 56%" },
  { name: "Emerald", primary: "160 84% 39%", accent: "158 64% 52%" },
  { name: "Rose", primary: "346 77% 49%", accent: "340 75% 55%" },
  { name: "Amber", primary: "38 92% 50%", accent: "43 96% 56%" },
  { name: "Violet", primary: "263 70% 50%", accent: "258 90% 66%" },
  { name: "Cyan", primary: "189 94% 43%", accent: "186 94% 41%" },
  { name: "Orange", primary: "25 95% 53%", accent: "21 90% 48%" },
  { name: "Slate", primary: "215 20% 65%", accent: "215 25% 27%" },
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

const plans = [
  {
    id: "concept",
    name: "Concept",
    price: "Free",
    description: "For exploring and experimenting",
    icon: Sparkles,
    features: [
      "Unlimited image renders",
      "Basic video generation",
      "Limited CAD exports",
      "Community support",
    ],
  },
  {
    id: "studio",
    name: "Studio",
    price: "$29/mo",
    description: "For professional designers",
    icon: Box,
    features: [
      "High-fidelity images",
      "Unlimited SD video",
      "Full CAD export suite",
      "Priority support",
      "Advanced rendering",
    ],
    popular: true,
  },
  {
    id: "production",
    name: "Production",
    price: "$99/mo",
    description: "For teams and studios",
    icon: Users,
    features: [
      "Everything in Studio",
      "Team collaboration",
      "Custom integrations",
      "Dedicated support",
      "API access",
      "White-label options",
    ],
  },
];

function isValidHSL(value: string): boolean {
  const parts = value.trim().split(/\s+/);
  if (parts.length !== 3) return false;
  const h = parseFloat(parts[0]);
  const s = parseFloat(parts[1]);
  const l = parseFloat(parts[2]);
  return !isNaN(h) && !isNaN(s) && !isNaN(l) && h >= 0 && h <= 360 && s >= 0 && s <= 100 && l >= 0 && l <= 100;
}

export default function SettingsPage() {
  const [, setLocation] = useLocation();
  const { theme, setTheme } = useTheme();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<SettingsTab>("account");
  const [open, setOpen] = useState(true);
  
  const [wrapLongLines, setWrapLongLines] = useState(false);
  const [showConversationPreviews, setShowConversationPreviews] = useState(true);
  const [enableStarryBackground, setEnableStarryBackground] = useState(true);
  const [improveModel, setImproveModel] = useState(false);
  const [personalizeWithHistory, setPersonalizeWithHistory] = useState(false);
  const [allowChatSharing, setAllowChatSharing] = useState(true);
  const [selectedColorPreset, setSelectedColorPreset] = useState(0);
  const [customPrimary, setCustomPrimary] = useState("");
  const [customAccent, setCustomAccent] = useState("");
  const [interfaceDensity, setInterfaceDensity] = useState<"compact" | "default" | "comfortable">("default");
  const [selectedLanguage, setSelectedLanguage] = useState("en");
  const [currentPlan, setCurrentPlan] = useState("concept");

  useEffect(() => {
    const storedPreset = localStorage.getItem("color-preset");
    const storedCustomPrimary = localStorage.getItem("custom-primary");
    const storedCustomAccent = localStorage.getItem("custom-accent");
    const storedLanguage = localStorage.getItem("language");
    
    if (storedLanguage) {
      setSelectedLanguage(storedLanguage);
    }
    
    if (storedCustomPrimary || storedCustomAccent) {
      if (storedCustomPrimary) {
        setCustomPrimary(storedCustomPrimary);
        document.documentElement.style.setProperty("--primary", storedCustomPrimary);
      }
      if (storedCustomAccent) {
        setCustomAccent(storedCustomAccent);
        document.documentElement.style.setProperty("--accent", storedCustomAccent);
      }
      setSelectedColorPreset(-1);
    } else if (storedPreset) {
      try {
        const preset = JSON.parse(storedPreset);
        const index = colorPresets.findIndex(p => p.primary === preset.primary && p.accent === preset.accent);
        if (index !== -1) {
          setSelectedColorPreset(index);
        }
        document.documentElement.style.setProperty("--primary", preset.primary);
        document.documentElement.style.setProperty("--accent", preset.accent);
      } catch {}
    }
  }, []);

  const handleClose = () => {
    setOpen(false);
    setTimeout(() => setLocation("/dashboard"), 150);
  };

  const applyColorPreset = (index: number) => {
    setSelectedColorPreset(index);
    const preset = colorPresets[index];
    document.documentElement.style.setProperty("--primary", preset.primary);
    document.documentElement.style.setProperty("--accent", preset.accent);
    localStorage.setItem("color-preset", JSON.stringify(preset));
    setCustomPrimary("");
    setCustomAccent("");
    localStorage.removeItem("custom-primary");
    localStorage.removeItem("custom-accent");
  };

  const applyCustomColors = () => {
    const primaryValid = isValidHSL(customPrimary);
    const accentValid = isValidHSL(customAccent);
    
    if (!primaryValid && customPrimary.trim()) {
      toast({
        title: "Invalid Primary Color",
        description: "Please enter a valid HSL value (e.g., 217 91% 60%)",
        variant: "destructive",
      });
      return;
    }
    
    if (!accentValid && customAccent.trim()) {
      toast({
        title: "Invalid Accent Color",
        description: "Please enter a valid HSL value (e.g., 174 72% 56%)",
        variant: "destructive",
      });
      return;
    }
    
    if (primaryValid) {
      document.documentElement.style.setProperty("--primary", customPrimary.trim());
      localStorage.setItem("custom-primary", customPrimary.trim());
    }
    if (accentValid) {
      document.documentElement.style.setProperty("--accent", customAccent.trim());
      localStorage.setItem("custom-accent", customAccent.trim());
    }
    
    if (primaryValid || accentValid) {
      localStorage.removeItem("color-preset");
      setSelectedColorPreset(-1);
      toast({
        title: "Colors Applied",
        description: "Your custom colors have been applied.",
      });
    }
  };

  const resetToDefaults = () => {
    setSelectedColorPreset(0);
    const defaultPreset = colorPresets[0];
    document.documentElement.style.setProperty("--primary", defaultPreset.primary);
    document.documentElement.style.setProperty("--accent", defaultPreset.accent);
    localStorage.setItem("color-preset", JSON.stringify(defaultPreset));
    setCustomPrimary("");
    setCustomAccent("");
    localStorage.removeItem("custom-primary");
    localStorage.removeItem("custom-accent");
    toast({
      title: "Reset Complete",
      description: "Colors have been reset to defaults.",
    });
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

  const handleUpgradePlan = (planId: string) => {
    if (planId === currentPlan) return;
    
    const plan = plans.find(p => p.id === planId);
    
    if (planId === "concept") {
      setCurrentPlan(planId);
      toast({
        title: "Plan Changed",
        description: "You've switched to the Concept (Free) plan.",
      });
      return;
    }
    
    toast({
      title: "Redirecting to Payment",
      description: `You'll be redirected to complete your ${plan?.name} subscription...`,
    });
    
    setTimeout(() => {
      setCurrentPlan(planId);
      toast({
        title: "Plan Upgraded",
        description: `You're now on the ${plan?.name} plan. (Demo - Stripe integration pending)`,
      });
    }, 1500);
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case "account":
        return (
          <div className="space-y-6">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-4">
                <Avatar className="h-16 w-16">
                  <AvatarImage src="" />
                  <AvatarFallback className="text-lg">GL</AvatarFallback>
                </Avatar>
                <div>
                  <p className="font-medium text-lg">Guest User</p>
                  <p className="text-sm text-muted-foreground">guest@scenographist.app</p>
                </div>
              </div>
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
              
              <div className="grid gap-4">
                {plans.map((plan) => {
                  const Icon = plan.icon;
                  const isCurrentPlan = plan.id === currentPlan;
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
                      <div className="flex items-start justify-between gap-4">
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
                            <p className="text-lg font-bold mt-1">{plan.price}</p>
                          </div>
                        </div>
                        <Button
                          variant={isCurrentPlan ? "outline" : "default"}
                          disabled={isCurrentPlan}
                          onClick={() => handleUpgradePlan(plan.id)}
                          data-testid={`button-plan-${plan.id}`}
                        >
                          {isCurrentPlan ? "Current Plan" : "Upgrade"}
                        </Button>
                      </div>
                      <div className="mt-4 grid grid-cols-2 gap-2">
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
            </div>
            
            <Separator />
            
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <CreditCard className="h-5 w-5 text-muted-foreground" />
                <div>
                  <span className="font-medium">Billing & Payment</span>
                  <p className="text-sm text-muted-foreground">Manage payment methods and invoices</p>
                </div>
              </div>
              <Button variant="outline" data-testid="button-manage-billing">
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
            
            <div className="space-y-3">
              <Label className="text-base font-medium">Color Theme</Label>
              <p className="text-sm text-muted-foreground">
                Choose a color palette that matches your style
              </p>
              <div className="grid grid-cols-2 gap-3">
                {colorPresets.map((preset, index) => (
                  <Button
                    key={preset.name}
                    variant={selectedColorPreset === index ? "default" : "outline"}
                    size="lg"
                    className="justify-start gap-3"
                    onClick={() => applyColorPreset(index)}
                    data-testid={`button-color-${preset.name.toLowerCase().replace(" ", "-")}`}
                  >
                    <div 
                      className="h-5 w-5 rounded-full shrink-0 border" 
                      style={{ backgroundColor: `hsl(${preset.primary})` }}
                      data-testid={`swatch-color-${preset.name.toLowerCase().replace(" ", "-")}`}
                    />
                    <span className="text-sm">{preset.name}</span>
                  </Button>
                ))}
              </div>
            </div>
            
            <Separator />
            
            <div className="space-y-3">
              <Label className="text-base font-medium">Custom Colors</Label>
              <p className="text-sm text-muted-foreground">
                Fine-tune your UI with custom HSL values
              </p>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="primary-color" className="text-sm">Primary Color (HSL)</Label>
                  <Input
                    id="primary-color"
                    placeholder="217 91% 60%"
                    value={customPrimary}
                    onChange={(e) => setCustomPrimary(e.target.value)}
                    className="font-mono text-sm"
                    data-testid="input-primary-color"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="accent-color" className="text-sm">Accent Color (HSL)</Label>
                  <Input
                    id="accent-color"
                    placeholder="174 72% 56%"
                    value={customAccent}
                    onChange={(e) => setCustomAccent(e.target.value)}
                    className="font-mono text-sm"
                    data-testid="input-accent-color"
                  />
                </div>
              </div>
              <Button 
                variant="outline" 
                size="sm" 
                onClick={applyCustomColors}
                data-testid="button-apply-colors"
              >
                Apply Custom Colors
              </Button>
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

            <div className="rounded-lg border p-4 space-y-3">
              <div className="flex items-center gap-3">
                <HardDrive className="h-5 w-5 text-muted-foreground" />
                <span className="font-medium">Storage Usage</span>
              </div>
              <Progress value={28} className="h-2" />
              <p className="text-sm text-muted-foreground">296.55 MB used of 1.07 GB</p>
            </div>
            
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
        className="max-w-3xl max-h-[80vh] p-0 gap-0 flex overflow-hidden [&>button]:hidden"
        data-testid="settings-modal"
      >
        <div className="w-56 border-r bg-muted/30 p-4 shrink-0">
          <DialogHeader className="mb-6">
            <DialogTitle className="text-xl px-2">Settings</DialogTitle>
            <DialogDescription className="sr-only">
              Configure your account, appearance, behavior, and data preferences
            </DialogDescription>
          </DialogHeader>
          <nav className="space-y-1">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <Button
                  key={tab.id}
                  variant={activeTab === tab.id ? "secondary" : "ghost"}
                  className="w-full justify-start gap-3"
                  onClick={() => setActiveTab(tab.id)}
                  data-testid={`tab-${tab.id}`}
                >
                  <Icon className="h-4 w-4" />
                  {tab.label}
                </Button>
              );
            })}
          </nav>
        </div>
        
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex items-center justify-end p-4 border-b">
            <Button
              variant="ghost"
              size="icon"
              onClick={handleClose}
              data-testid="button-close-settings"
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
          
          <ScrollArea className="flex-1 p-6">
            {renderTabContent()}
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
  );
}
