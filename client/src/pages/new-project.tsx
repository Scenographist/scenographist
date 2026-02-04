import { useState, useRef, useEffect } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import {
  Send,
  ChevronDown,
  Check,
  Paperclip,
  Sparkles,
  Box,
  Users,
  Settings2,
  X,
  Loader2,
  Clapperboard,
  Theater,
  Film,
  Home,
  Building2,
  FileUp,
  PenTool,
  Clock,
  FolderKanban,
  HardDrive,
  Cloud,
  Image,
  Video,
  Cuboid,
  FileCode,
  Sun,
  Layers,
  Camera,
  Ruler,
  Palette,
  Brush,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo, styleOptions, materialOptions, lightingOptions, cameraOptions, colorPaletteOptions, densityOptions } from "@shared/schema";
import type { ProjectCategory, ChatType, DesignIntent, SpatialConstraints, Project } from "@shared/schema";

const categoryIcons: Record<ProjectCategory, React.ComponentType<{ className?: string }>> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};

const chatTypeIcons: Record<ChatType, React.ComponentType<{ className?: string }>> = {
  concept: Sparkles,
  studio: Box,
  production: Users,
};

type GenerationMode = "image" | "video" | "3d" | "cad";

const generationModeIcons: Record<GenerationMode, React.ComponentType<{ className?: string }>> = {
  image: Image,
  video: Video,
  "3d": Cuboid,
  cad: FileCode,
};

export default function NewProject() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  
  const [message, setMessage] = useState("");
  const [category, setCategory] = useState<ProjectCategory>("set-design");
  const [chatType, setChatType] = useState<ChatType>("concept");
  
  // Generation Modes
  const [generationModes, setGenerationModes] = useState<GenerationMode[]>(["image"]);
  
  // Spatial Program
  const [spatialWidth, setSpatialWidth] = useState<string>("");
  const [spatialDepth, setSpatialDepth] = useState<string>("");
  const [spatialHeight, setSpatialHeight] = useState<string>("");
  const [spatialCapacity, setSpatialCapacity] = useState<string>("");
  const [spatialDensity, setSpatialDensity] = useState<string>("comfortable");
  
  // Material System
  const [primaryMaterials, setPrimaryMaterials] = useState<string[]>([]);
  const [secondaryMaterials, setSecondaryMaterials] = useState<string[]>([]);
  const [accentMaterials, setAccentMaterials] = useState<string[]>([]);
  const [sustainabilityMaterials, setSustainabilityMaterials] = useState<string[]>([]);
  
  // Lighting & Atmosphere
  const [lightingType, setLightingType] = useState<string>("");
  const [lightingIntensity, setLightingIntensity] = useState<string>("medium");
  const [lightingTime, setLightingTime] = useState<string>("");
  
  // Visualization & Camera
  const [cameraView, setCameraView] = useState<string>("");
  
  // Color & Mood
  const [colorDominant, setColorDominant] = useState<string>("");
  const [colorMood, setColorMood] = useState<string>("");
  
  // Design Style (Hierarchical)
  const [styleHierarchy, setStyleHierarchy] = useState<{ primary: string[]; secondary: string[]; atmospheric: string[]; excluded: string[] }>({ primary: [], secondary: [], atmospheric: [], excluded: [] });
  
  // Project subcategory
  const [projectSubcategory, setProjectSubcategory] = useState<string>("");

  const toggleGenerationMode = (mode: GenerationMode) => {
    setGenerationModes(prev => 
      prev.includes(mode) 
        ? prev.filter(m => m !== mode)
        : [...prev, mode]
    );
  };

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  }, [message]);

  const createProjectMutation = useMutation({
    mutationFn: async () => {
      const projectTitle = message.slice(0, 50) || "Untitled Project";
      const response = await apiRequest("POST", "/api/projects", {
        title: projectTitle,
        category,
        chatType,
        designIntent: {
          styles: styleHierarchy.primary,
          mood: colorMood,
          colorPalette: colorDominant,
          budgetLevel: "medium",
        },
        spatialConstraints: {
          width: spatialWidth ? parseFloat(spatialWidth) : undefined,
          depth: spatialDepth ? parseFloat(spatialDepth) : undefined,
          height: spatialHeight ? parseFloat(spatialHeight) : undefined,
          audienceCapacity: spatialCapacity ? parseInt(spatialCapacity) : undefined,
        },
      });
      return response.json() as Promise<Project>;
    },
    onSuccess: async (project) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      
      // Store the initial prompt in sessionStorage so project-detail can auto-send it
      if (message.trim()) {
        sessionStorage.setItem(`project_${project.id}_initial_prompt`, message);
      }
      
      toast({
        title: "Project created",
        description: `${project.title} has been created successfully.`,
      });
      setLocation(`/projects/${project.id}`);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to create project. Please try again.",
        variant: "destructive",
      });
    },
  });

  const handleSubmit = () => {
    if (!message.trim()) return;
    createProjectMutation.mutate();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const insertParametersToPrompt = () => {
    const blocks: string[] = [];
    
    // Spatial Program
    const hasSpatial = spatialWidth || spatialDepth || spatialHeight || spatialCapacity;
    if (hasSpatial) {
      const spatialLines = ["Spatial Program:"];
      if (spatialWidth) spatialLines.push(`  Width: ${spatialWidth}m`);
      if (spatialDepth) spatialLines.push(`  Depth: ${spatialDepth}m`);
      if (spatialHeight) spatialLines.push(`  Height: ${spatialHeight}m`);
      if (spatialCapacity) spatialLines.push(`  Capacity: ~${spatialCapacity} people`);
      if (spatialDensity) spatialLines.push(`  Density: ${spatialDensity}`);
      blocks.push(spatialLines.join("\n"));
    }
    
    // Material System
    const hasMaterials = primaryMaterials.length || secondaryMaterials.length || accentMaterials.length || sustainabilityMaterials.length;
    if (hasMaterials) {
      const materialLines = ["Material System:"];
      if (primaryMaterials.length) materialLines.push(`  Primary: ${primaryMaterials.join(", ")}`);
      if (secondaryMaterials.length) materialLines.push(`  Secondary: ${secondaryMaterials.join(", ")}`);
      if (accentMaterials.length) materialLines.push(`  Accents: ${accentMaterials.join(", ")}`);
      if (sustainabilityMaterials.length) materialLines.push(`  Sustainability: ${sustainabilityMaterials.join(", ")}`);
      blocks.push(materialLines.join("\n"));
    }
    
    // Lighting & Atmosphere
    const hasLighting = lightingType || lightingTime;
    if (hasLighting) {
      const lightLines = ["Lighting:"];
      if (lightingType) lightLines.push(`  Type: ${lightingType}`);
      if (lightingIntensity && lightingIntensity !== "medium") lightLines.push(`  Intensity: ${lightingIntensity}`);
      if (lightingTime) lightLines.push(`  Time: ${lightingTime}`);
      blocks.push(lightLines.join("\n"));
    }
    
    // Visualization & Camera
    if (cameraView) {
      blocks.push(`Visualization:\n  Camera: ${cameraView}`);
    }
    
    // Color & Mood
    const hasColor = colorDominant || colorMood;
    if (hasColor) {
      const colorLines = ["Color Palette:"];
      if (colorDominant) colorLines.push(`  Dominant: ${colorDominant}`);
      if (colorMood) colorLines.push(`  Mood: ${colorMood}`);
      blocks.push(colorLines.join("\n"));
    }
    
    // Design Style (hierarchical)
    const hasStyles = styleHierarchy.primary.length || styleHierarchy.secondary.length || styleHierarchy.atmospheric.length || styleHierarchy.excluded.length;
    if (hasStyles) {
      const styleLines = ["Design Style:"];
      if (styleHierarchy.primary.length) styleLines.push(`  Primary: ${styleHierarchy.primary.join(", ")}`);
      if (styleHierarchy.secondary.length) styleLines.push(`  Secondary: ${styleHierarchy.secondary.join(", ")}`);
      if (styleHierarchy.atmospheric.length) styleLines.push(`  Atmospheric: ${styleHierarchy.atmospheric.join(", ")}`);
      if (styleHierarchy.excluded.length) styleLines.push(`  Excluded: ${styleHierarchy.excluded.join(", ")}`);
      blocks.push(styleLines.join("\n"));
    }
    
    // Category/Domain
    if (category || projectSubcategory) {
      const catLines = ["Project Category:"];
      if (category) catLines.push(`  Domain: ${categoryInfo[category]?.name || category}`);
      if (projectSubcategory) catLines.push(`  Subcategory: ${projectSubcategory}`);
      blocks.push(catLines.join("\n"));
    }
    
    // Output modes
    if (generationModes.length) {
      const modeText = generationModes.map(m => m === "3d" ? "3D" : m === "cad" ? "CAD" : m.charAt(0).toUpperCase() + m.slice(1)).join(", ");
      blocks.push(`Outputs Required:\n  ${modeText}`);
    }
    
    if (blocks.length === 0) {
      toast({ title: "No parameters", description: "Select some parameters first.", variant: "destructive" });
      return;
    }
    
    const paramText = blocks.join("\n\n") + "\n\n";
    setMessage(prev => paramText + prev);
    toast({ title: "Parameters inserted", description: "Structured parameters added to your prompt." });
  };

  const TierIcon = chatTypeIcons[chatType];

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 flex flex-col items-center justify-center p-6">
        <div className="max-w-2xl w-full text-center space-y-6">
          <div className="space-y-2">
            <h1 className="text-3xl font-semibold tracking-tight">Start a new project</h1>
            <p className="text-muted-foreground whitespace-pre-line">
              The first mark on the infinite black canvas…{"\n"}
              is yours.{"\n"}
              What form shall emerge from the silence?
            </p>
          </div>
          
          <div className="flex flex-wrap justify-center gap-2">
            {(Object.entries(categoryInfo) as [ProjectCategory, { name: string }][]).map(([key, info]) => {
              const Icon = categoryIcons[key];
              return (
                <Badge
                  key={key}
                  variant={category === key ? "default" : "outline"}
                  className="cursor-pointer px-3 py-1.5 gap-1.5 rounded-full"
                  onClick={() => setCategory(key)}
                  data-testid={`badge-category-${key}`}
                >
                  <Icon className="h-3 w-3" />
                  {info.name}
                </Badge>
              );
            })}
          </div>
        </div>
      </div>
      
      <div className="border-t bg-background p-4">
        <div className="max-w-3xl mx-auto space-y-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 flex items-center gap-2 rounded-full border bg-background p-1.5 min-h-[44px]">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0 h-8 w-8 rounded-full"
                    data-testid="button-attach"
                  >
                    <Paperclip className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-64 p-2">
                  <DropdownMenuItem className="gap-3 py-2 cursor-pointer">
                    <FileUp className="h-4 w-4" />
                    <span>Upload a file</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem className="gap-3 py-2 cursor-pointer">
                    <PenTool className="h-4 w-4" />
                    <span>Draw a sketch</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="gap-3 py-2 cursor-pointer">
                    <HardDrive className="h-4 w-4" />
                    <span>Connect Google Drive</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem className="gap-3 py-2 cursor-pointer">
                    <Cloud className="h-4 w-4" />
                    <span>Connect Microsoft OneDrive</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger className="gap-3 py-2 cursor-pointer">
                      <Clock className="h-4 w-4" />
                      <span>Recent</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuItem className="cursor-pointer">Recent Project 1</DropdownMenuItem>
                      <DropdownMenuItem className="cursor-pointer">Recent Project 2</DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger className="gap-3 py-2 cursor-pointer">
                      <FolderKanban className="h-4 w-4" />
                      <span>Projects</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuItem className="cursor-pointer">All Projects</DropdownMenuItem>
                      <DropdownMenuItem className="cursor-pointer">Shared with me</DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </DropdownMenuContent>
              </DropdownMenu>
              
              <Textarea
                ref={textareaRef}
                placeholder="Describe your vision..."
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={handleKeyDown}
                className="min-h-[32px] max-h-[200px] resize-none border-0 focus-visible:ring-0 p-2 py-1.5 text-sm"
                rows={1}
                data-testid="textarea-message"
              />
              
              <div className="flex items-center gap-1 shrink-0">
                <Popover open={tierPopoverOpen} onOpenChange={setTierPopoverOpen}>
                  <PopoverTrigger asChild>
                    <Button 
                      variant="outline" 
                      className="rounded-full h-8 w-8 sm:h-8 sm:w-auto sm:px-3 px-0 flex items-center justify-center gap-1.5"
                      data-testid="button-tier-selector"
                    >
                      <TierIcon className="h-4 w-4 shrink-0" />
                      <span className="capitalize hidden sm:inline text-[11px] font-medium">{chatType}</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent 
                    align="end" 
                    className="w-80 p-0"
                    data-testid="popover-tier-options"
                  >
                    <div className="p-2 space-y-1">
                      {(Object.entries(chatTypeInfo) as [ChatType, typeof chatTypeInfo[ChatType]][]).map(
                        ([key, info]) => {
                          const Icon = chatTypeIcons[key];
                          return (
                            <button
                              key={key}
                              className={`w-full flex items-start gap-3 p-3 rounded-md text-left hover-elevate transition-colors ${
                                chatType === key ? "bg-accent" : ""
                              }`}
                              onClick={() => {
                                setChatType(key);
                                setTierPopoverOpen(false);
                              }}
                              data-testid={`option-tier-${key}`}
                            >
                              <Icon className="h-5 w-5 mt-0.5 shrink-0" />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="font-medium">{info.name}</span>
                                  {chatType === key && (
                                    <Check className="h-4 w-4 text-primary" />
                                  )}
                                </div>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {info.description}
                                </p>
                              </div>
                            </button>
                          );
                        }
                      )}
                    </div>
                    <Separator />
                    <div className="p-3">
                      <div className="flex items-center justify-between p-2 rounded-md bg-muted">
                        <div className="flex items-center gap-2">
                          <Users className="h-4 w-4" />
                          <div>
                            <p className="text-sm font-medium">Production</p>
                            <p className="text-xs text-muted-foreground">Unlock all capabilities</p>
                          </div>
                        </div>
                        <Button size="sm" variant="default" data-testid="button-upgrade">
                          Upgrade
                        </Button>
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>
                
                <Button
                  size="icon"
                  disabled={!message.trim() || createProjectMutation.isPending}
                  onClick={handleSubmit}
                  className="rounded-full h-8 w-8 shrink-0"
                  data-testid="button-send"
                >
                  {createProjectMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </div>
            
            <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
              <SheetTrigger asChild>
                <Button 
                  variant="outline" 
                  size="icon" 
                  className="rounded-full h-10 w-10 shrink-0"
                  data-testid="button-settings"
                >
                  <Settings2 className="h-4 w-4" />
                </Button>
              </SheetTrigger>
              <SheetContent className="w-[340px] sm:w-[420px] p-0">
                <SheetHeader className="px-4 pt-4 pb-2">
                  <SheetTitle className="flex items-center gap-2">
                    <Settings2 className="h-5 w-5" />
                    Parameters
                  </SheetTitle>
                </SheetHeader>
                <ScrollArea className="h-[calc(100vh-160px)]">
                  <div className="space-y-2 p-4">
                    {/* Output Modes */}
                    <Collapsible defaultOpen className="border rounded-md">
                      <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-outputs">
                        <div className="flex items-center gap-2">
                          <Cuboid className="h-4 w-4 text-primary" />
                          <span className="font-medium text-sm">Outputs Required</span>
                        </div>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="px-3 pb-3">
                        <div className="grid grid-cols-2 gap-2">
                          {(Object.entries(generationModeIcons) as [GenerationMode, React.ComponentType<{ className?: string }>][]).map(([mode, Icon]) => (
                            <Button
                              key={mode}
                              variant={generationModes.includes(mode) ? "default" : "outline"}
                              size="sm"
                              className="justify-start gap-2"
                              onClick={() => toggleGenerationMode(mode)}
                              data-testid={`param-mode-${mode}`}
                            >
                              <Icon className="h-4 w-4" />
                              <span className="capitalize">{mode === "3d" ? "3D" : mode === "cad" ? "CAD" : mode}</span>
                            </Button>
                          ))}
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                    
                    {/* Spatial Program */}
                    <Collapsible className="border rounded-md">
                      <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-spatial">
                        <div className="flex items-center gap-2">
                          <Ruler className="h-4 w-4 text-primary" />
                          <span className="font-medium text-sm">Spatial Program</span>
                        </div>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="px-3 pb-3 space-y-3">
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <Label className="text-xs text-muted-foreground">Width (m)</Label>
                            <Input 
                              type="number" 
                              placeholder="10" 
                              value={spatialWidth} 
                              onChange={(e) => setSpatialWidth(e.target.value)}
                              className="h-8"
                              data-testid="input-spatial-width"
                            />
                          </div>
                          <div>
                            <Label className="text-xs text-muted-foreground">Depth (m)</Label>
                            <Input 
                              type="number" 
                              placeholder="10" 
                              value={spatialDepth} 
                              onChange={(e) => setSpatialDepth(e.target.value)}
                              className="h-8"
                              data-testid="input-spatial-depth"
                            />
                          </div>
                          <div>
                            <Label className="text-xs text-muted-foreground">Height (m)</Label>
                            <Input 
                              type="number" 
                              placeholder="5" 
                              value={spatialHeight} 
                              onChange={(e) => setSpatialHeight(e.target.value)}
                              className="h-8"
                              data-testid="input-spatial-height"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <Label className="text-xs text-muted-foreground">Capacity</Label>
                            <Input 
                              type="number" 
                              placeholder="50" 
                              value={spatialCapacity} 
                              onChange={(e) => setSpatialCapacity(e.target.value)}
                              className="h-8"
                              data-testid="input-spatial-capacity"
                            />
                          </div>
                          <div>
                            <Label className="text-xs text-muted-foreground">Density</Label>
                            <Select value={spatialDensity} onValueChange={setSpatialDensity}>
                              <SelectTrigger className="h-8" data-testid="select-spatial-density">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {densityOptions.map(d => (
                                  <SelectItem key={d} value={d} className="capitalize">{d}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                    
                    {/* Material System */}
                    <Collapsible className="border rounded-md">
                      <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-materials">
                        <div className="flex items-center gap-2">
                          <Layers className="h-4 w-4 text-primary" />
                          <span className="font-medium text-sm">Material System</span>
                        </div>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="px-3 pb-3 space-y-3">
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Primary</Label>
                          <div className="flex flex-wrap gap-1">
                            {materialOptions.primary.map(m => (
                              <Badge
                                key={m}
                                variant={primaryMaterials.includes(m) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setPrimaryMaterials(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
                              >
                                {m}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Secondary</Label>
                          <div className="flex flex-wrap gap-1">
                            {materialOptions.secondary.map(m => (
                              <Badge
                                key={m}
                                variant={secondaryMaterials.includes(m) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setSecondaryMaterials(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
                              >
                                {m}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Accents</Label>
                          <div className="flex flex-wrap gap-1">
                            {materialOptions.accents.map(m => (
                              <Badge
                                key={m}
                                variant={accentMaterials.includes(m) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setAccentMaterials(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
                              >
                                {m}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Sustainability</Label>
                          <div className="flex flex-wrap gap-1">
                            {materialOptions.sustainability.map(m => (
                              <Badge
                                key={m}
                                variant={sustainabilityMaterials.includes(m) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setSustainabilityMaterials(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
                              >
                                {m.replace("-", " ")}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                    
                    {/* Lighting & Atmosphere */}
                    <Collapsible className="border rounded-md">
                      <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-lighting">
                        <div className="flex items-center gap-2">
                          <Sun className="h-4 w-4 text-primary" />
                          <span className="font-medium text-sm">Lighting & Atmosphere</span>
                        </div>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="px-3 pb-3 space-y-3">
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Type</Label>
                          <div className="flex flex-wrap gap-1">
                            {lightingOptions.types.map(t => (
                              <Badge
                                key={t}
                                variant={lightingType === t ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setLightingType(prev => prev === t ? "" : t)}
                              >
                                {t}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <Label className="text-xs text-muted-foreground">Intensity</Label>
                            <Select value={lightingIntensity} onValueChange={setLightingIntensity}>
                              <SelectTrigger className="h-8">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {lightingOptions.intensity.map(i => (
                                  <SelectItem key={i} value={i} className="capitalize">{i}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div>
                            <Label className="text-xs text-muted-foreground">Time</Label>
                            <Select value={lightingTime} onValueChange={setLightingTime}>
                              <SelectTrigger className="h-8">
                                <SelectValue placeholder="Select..." />
                              </SelectTrigger>
                              <SelectContent>
                                {lightingOptions.timeReference.map(t => (
                                  <SelectItem key={t} value={t} className="capitalize">{t.replace("-", " ")}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                    
                    {/* Visualization & Camera */}
                    <Collapsible className="border rounded-md">
                      <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-camera">
                        <div className="flex items-center gap-2">
                          <Camera className="h-4 w-4 text-primary" />
                          <span className="font-medium text-sm">Visualization & Camera</span>
                        </div>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="px-3 pb-3">
                        <div className="flex flex-wrap gap-1">
                          {cameraOptions.map(c => (
                            <Badge
                              key={c}
                              variant={cameraView === c ? "default" : "outline"}
                              className="cursor-pointer capitalize text-xs"
                              onClick={() => setCameraView(prev => prev === c ? "" : c)}
                            >
                              {c.replace("-", " ")}
                            </Badge>
                          ))}
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                    
                    {/* Color & Mood */}
                    <Collapsible className="border rounded-md">
                      <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-color">
                        <div className="flex items-center gap-2">
                          <Palette className="h-4 w-4 text-primary" />
                          <span className="font-medium text-sm">Color & Mood</span>
                        </div>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="px-3 pb-3 space-y-3">
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Dominant Color</Label>
                          <div className="flex flex-wrap gap-1">
                            {colorPaletteOptions.dominant.map(c => (
                              <Badge
                                key={c}
                                variant={colorDominant === c ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setColorDominant(prev => prev === c ? "" : c)}
                              >
                                {c.replace("-", " ")}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Emotional Mood</Label>
                          <div className="flex flex-wrap gap-1">
                            {colorPaletteOptions.mood.map(m => (
                              <Badge
                                key={m}
                                variant={colorMood === m ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setColorMood(prev => prev === m ? "" : m)}
                              >
                                {m}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                    
                    {/* Design Style (Hierarchical) */}
                    <Collapsible defaultOpen className="border rounded-md">
                      <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-style">
                        <div className="flex items-center gap-2">
                          <Brush className="h-4 w-4 text-primary" />
                          <span className="font-medium text-sm">Design Style</span>
                        </div>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="px-3 pb-3 space-y-3">
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Primary Styles</Label>
                          <div className="flex flex-wrap gap-1">
                            {styleOptions.slice(0, 7).map(s => (
                              <Badge
                                key={s}
                                variant={styleHierarchy.primary.includes(s) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setStyleHierarchy(prev => ({
                                  ...prev,
                                  primary: prev.primary.includes(s) ? prev.primary.filter(x => x !== s) : [...prev.primary, s]
                                }))}
                                data-testid={`style-primary-${s}`}
                              >
                                {s}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Secondary Styles</Label>
                          <div className="flex flex-wrap gap-1">
                            {styleOptions.slice(7).map(s => (
                              <Badge
                                key={s}
                                variant={styleHierarchy.secondary.includes(s) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setStyleHierarchy(prev => ({
                                  ...prev,
                                  secondary: prev.secondary.includes(s) ? prev.secondary.filter(x => x !== s) : [...prev.secondary, s]
                                }))}
                                data-testid={`style-secondary-${s}`}
                              >
                                {s.replace("-", " ")}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Atmospheric</Label>
                          <div className="flex flex-wrap gap-1">
                            {["dramatic", "immersive", "dynamic", "serene", "bold"].map(s => (
                              <Badge
                                key={s}
                                variant={styleHierarchy.atmospheric.includes(s) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setStyleHierarchy(prev => ({
                                  ...prev,
                                  atmospheric: prev.atmospheric.includes(s) ? prev.atmospheric.filter(x => x !== s) : [...prev.atmospheric, s]
                                }))}
                                data-testid={`style-atmospheric-${s}`}
                              >
                                {s}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Excluded (styles to avoid)</Label>
                          <div className="flex flex-wrap gap-1">
                            {["classical", "art-deco", "baroque", "ornate", "traditional"].map(s => (
                              <Badge
                                key={s}
                                variant={styleHierarchy.excluded.includes(s) ? "destructive" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => setStyleHierarchy(prev => ({
                                  ...prev,
                                  excluded: prev.excluded.includes(s) ? prev.excluded.filter(x => x !== s) : [...prev.excluded, s]
                                }))}
                                data-testid={`style-excluded-${s}`}
                              >
                                {s.replace("-", " ")}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                    
                    {/* Category & Domain */}
                    <Collapsible className="border rounded-md">
                      <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-category">
                        <div className="flex items-center gap-2">
                          <FolderKanban className="h-4 w-4 text-primary" />
                          <span className="font-medium text-sm">Category & Domain</span>
                        </div>
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="px-3 pb-3 space-y-3">
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">Project Domain</Label>
                          <p className="text-sm font-medium capitalize">{categoryInfo[category]?.name || "Set Design"}</p>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground">Subcategory</Label>
                          <Select value={projectSubcategory} onValueChange={setProjectSubcategory}>
                            <SelectTrigger className="h-8" data-testid="select-subcategory">
                              <SelectValue placeholder="Select subcategory..." />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="conceptual">Conceptual / Experimental</SelectItem>
                              <SelectItem value="realistic">Realistic / Production-Ready</SelectItem>
                              <SelectItem value="schematic">Schematic / Technical</SelectItem>
                              <SelectItem value="mood-board">Mood Board / Inspiration</SelectItem>
                              <SelectItem value="client-presentation">Client Presentation</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                </ScrollArea>
                
                <div className="p-4 border-t">
                  <Button 
                    className="w-full gap-2" 
                    onClick={insertParametersToPrompt}
                    data-testid="button-insert-parameters"
                  >
                    <Send className="h-4 w-4" />
                    Insert to Prompt
                  </Button>
                </div>
              </SheetContent>
            </Sheet>
          </div>
          
          <p className="text-xs text-center text-muted-foreground">
            AI-powered scenography for set design, architecture, and film visualization
          </p>
        </div>
      </div>
    </div>
  );
}
