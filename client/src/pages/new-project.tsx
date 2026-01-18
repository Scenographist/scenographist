import { useState, useRef, useEffect } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import {
  Send,
  ChevronUp,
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
  Type,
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
  Eye,
  Wand2,
  Camera,
  Sofa,
  TreeDeciduous,
  Volume2,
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
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Slider } from "@/components/ui/slider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo, styleOptions } from "@shared/schema";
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

export default function NewProject() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  
  const [message, setMessage] = useState("");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<ProjectCategory>("set-design");
  const [chatType, setChatType] = useState<ChatType>("concept");
  const [designIntent, setDesignIntent] = useState<DesignIntent>({
    styles: [],
    mood: "",
    colorPalette: "",
    budgetLevel: "medium",
  });
  const [spatialConstraints, setSpatialConstraints] = useState<SpatialConstraints>({});
  
  const [generationParams, setGenerationParams] = useState({
    lighting: "natural",
    materials: [] as string[],
    perspective: "eye-level",
    resolution: "high",
    iterations: 3,
    aspectRatio: "16:9",
    negativePrompt: "",
    audienceLayout: "",
    props: "",
    performanceIntegration: "",
    soundTechSpecs: "",
    sceneNarrative: "",
    cameraMovements: "",
    setDressing: "",
    timeOfDay: "day",
    roomType: "",
    furniture: "",
    spatialFlow: "",
    sustainability: "",
    buildingType: "",
    siteContext: "",
    structuralElements: "",
    zoningRegulations: "",
  });

  const lightingOptions = ["natural", "dramatic", "soft", "studio", "golden-hour", "night", "neon"];
  const materialOptions = ["wood", "metal", "fabric", "glass", "concrete", "marble", "leather", "plastic"];
  const perspectiveOptions = ["eye-level", "birds-eye", "worms-eye", "isometric", "first-person", "cinematic"];
  const resolutionOptions = ["low", "medium", "high", "ultra"];
  const aspectRatios = ["1:1", "4:3", "16:9", "21:9", "9:16"];
  const timeOfDayOptions = ["dawn", "day", "golden-hour", "dusk", "night"];

  const toggleMaterial = (material: string) => {
    setGenerationParams((prev) => ({
      ...prev,
      materials: prev.materials.includes(material)
        ? prev.materials.filter((m) => m !== material)
        : [...prev.materials, material],
    }));
  };

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  }, [message]);

  const createProjectMutation = useMutation({
    mutationFn: async () => {
      const projectTitle = title.trim() || message.slice(0, 50) || "Untitled Project";
      const response = await apiRequest("POST", "/api/projects", {
        title: projectTitle,
        category,
        chatType,
        designIntent: {
          ...designIntent,
          mood: designIntent.mood || message,
        },
        spatialConstraints,
      });
      return response.json() as Promise<Project>;
    },
    onSuccess: async (project) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      
      if (message.trim()) {
        await apiRequest("POST", `/api/projects/${project.id}/messages`, {
          content: message,
        });
        queryClient.invalidateQueries({ queryKey: ["/api/projects", project.id, "messages"] });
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

  const toggleStyle = (style: string) => {
    setDesignIntent((prev) => ({
      ...prev,
      styles: prev.styles.includes(style)
        ? prev.styles.filter((s) => s !== style)
        : [...prev.styles, style],
    }));
  };

  const TierIcon = chatTypeIcons[chatType];

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 flex flex-col items-center justify-center p-6">
        <div className="max-w-2xl w-full text-center space-y-6">
          <div className="space-y-2">
            <h1 className="text-3xl font-semibold tracking-tight">Start a new project</h1>
            <p className="text-muted-foreground">
              Describe your scenography vision and let AI help bring it to life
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
                    <Type className="h-4 w-4" />
                    <span>Add text content</span>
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
                  <SheetTitle>Generation Settings</SheetTitle>
                </SheetHeader>
                <ScrollArea className="h-[calc(100vh-80px)]">
                  <div className="px-4 pb-4">
                    <Tabs defaultValue="common" className="w-full">
                      <TabsList className="grid w-full grid-cols-4 mb-4">
                        <TabsTrigger value="common" className="text-xs gap-1" data-testid="tab-common">
                          <Wand2 className="h-3 w-3" />
                          <span className="hidden sm:inline">Common</span>
                        </TabsTrigger>
                        <TabsTrigger value="assets" className="text-xs gap-1" data-testid="tab-assets">
                          <Image className="h-3 w-3" />
                          <span className="hidden sm:inline">Assets</span>
                        </TabsTrigger>
                        <TabsTrigger value="category" className="text-xs gap-1" data-testid="tab-category">
                          <Layers className="h-3 w-3" />
                          <span className="hidden sm:inline">Category</span>
                        </TabsTrigger>
                        <TabsTrigger value="spatial" className="text-xs gap-1" data-testid="tab-spatial">
                          <Cuboid className="h-3 w-3" />
                          <span className="hidden sm:inline">Spatial</span>
                        </TabsTrigger>
                      </TabsList>

                      <TabsContent value="common" className="space-y-4 mt-0">
                        <div className="space-y-2">
                          <Label>Category</Label>
                          <div className="grid grid-cols-2 gap-2">
                            {(Object.entries(categoryInfo) as [ProjectCategory, { name: string }][]).map(([key, info]) => {
                              const Icon = categoryIcons[key];
                              return (
                                <Button
                                  key={key}
                                  variant={category === key ? "default" : "outline"}
                                  size="sm"
                                  className="justify-start gap-2"
                                  onClick={() => setCategory(key)}
                                  data-testid={`button-category-${key}`}
                                >
                                  <Icon className="h-3 w-3" />
                                  <span className="truncate text-xs">{info.name}</span>
                                </Button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-2">
                          <Label>Design Style</Label>
                          <div className="flex flex-wrap gap-1.5">
                            {styleOptions.map((style) => (
                              <Badge
                                key={style}
                                variant={designIntent.styles.includes(style) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => toggleStyle(style)}
                                data-testid={`badge-style-${style}`}
                              >
                                {style}
                              </Badge>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-2">
                          <Label>Mood / Atmosphere</Label>
                          <Input
                            placeholder="e.g., Eerie, Vibrant, Serene"
                            value={designIntent.mood}
                            onChange={(e) =>
                              setDesignIntent((prev) => ({ ...prev, mood: e.target.value }))
                            }
                            data-testid="input-mood"
                          />
                        </div>

                        <div className="space-y-2">
                          <Label>Color Palette</Label>
                          <Input
                            placeholder="e.g., Deep blues, warm golds"
                            value={designIntent.colorPalette}
                            onChange={(e) =>
                              setDesignIntent((prev) => ({ ...prev, colorPalette: e.target.value }))
                            }
                            data-testid="input-color-palette"
                          />
                        </div>

                        <div className="space-y-2">
                          <Label className="flex items-center gap-2">
                            <Sun className="h-3 w-3" /> Lighting
                          </Label>
                          <Select
                            value={generationParams.lighting}
                            onValueChange={(value) =>
                              setGenerationParams((prev) => ({ ...prev, lighting: value }))
                            }
                          >
                            <SelectTrigger data-testid="select-lighting">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {lightingOptions.map((opt) => (
                                <SelectItem key={opt} value={opt} className="capitalize">
                                  {opt.replace("-", " ")}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-2">
                          <Label className="flex items-center gap-2">
                            <Layers className="h-3 w-3" /> Materials
                          </Label>
                          <div className="flex flex-wrap gap-1.5">
                            {materialOptions.map((material) => (
                              <Badge
                                key={material}
                                variant={generationParams.materials.includes(material) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs"
                                onClick={() => toggleMaterial(material)}
                                data-testid={`badge-material-${material}`}
                              >
                                {material}
                              </Badge>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-2">
                          <Label className="flex items-center gap-2">
                            <Eye className="h-3 w-3" /> Perspective / View
                          </Label>
                          <Select
                            value={generationParams.perspective}
                            onValueChange={(value) =>
                              setGenerationParams((prev) => ({ ...prev, perspective: value }))
                            }
                          >
                            <SelectTrigger data-testid="select-perspective">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {perspectiveOptions.map((opt) => (
                                <SelectItem key={opt} value={opt} className="capitalize">
                                  {opt.replace("-", " ")}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-2">
                          <Label>Budget Level</Label>
                          <Select
                            value={designIntent.budgetLevel}
                            onValueChange={(value: "low" | "medium" | "high" | "unlimited") =>
                              setDesignIntent((prev) => ({ ...prev, budgetLevel: value }))
                            }
                          >
                            <SelectTrigger data-testid="select-budget">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="low">Low</SelectItem>
                              <SelectItem value="medium">Medium</SelectItem>
                              <SelectItem value="high">High</SelectItem>
                              <SelectItem value="unlimited">Unlimited</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </TabsContent>

                      <TabsContent value="assets" className="space-y-4 mt-0">
                        <Accordion type="multiple" defaultValue={["images"]} className="w-full">
                          <AccordionItem value="images">
                            <AccordionTrigger className="text-sm py-2" data-testid="accordion-images">
                              <div className="flex items-center gap-2">
                                <Image className="h-4 w-4" />
                                Images
                              </div>
                            </AccordionTrigger>
                            <AccordionContent className="space-y-3 pt-2">
                              <div className="space-y-2">
                                <Label className="text-xs">Resolution</Label>
                                <Select
                                  value={generationParams.resolution}
                                  onValueChange={(value) =>
                                    setGenerationParams((prev) => ({ ...prev, resolution: value }))
                                  }
                                >
                                  <SelectTrigger data-testid="select-resolution">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {resolutionOptions.map((opt) => (
                                      <SelectItem key={opt} value={opt} className="capitalize">
                                        {opt === "ultra" ? "4K Ultra" : opt === "high" ? "2K High" : opt === "medium" ? "1080p" : "720p"}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Aspect Ratio</Label>
                                <Select
                                  value={generationParams.aspectRatio}
                                  onValueChange={(value) =>
                                    setGenerationParams((prev) => ({ ...prev, aspectRatio: value }))
                                  }
                                >
                                  <SelectTrigger data-testid="select-aspect-ratio">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {aspectRatios.map((ratio) => (
                                      <SelectItem key={ratio} value={ratio}>
                                        {ratio}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Variations: {generationParams.iterations}</Label>
                                <Slider
                                  value={[generationParams.iterations]}
                                  onValueChange={([value]) =>
                                    setGenerationParams((prev) => ({ ...prev, iterations: value }))
                                  }
                                  min={1}
                                  max={8}
                                  step={1}
                                  data-testid="slider-iterations"
                                />
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Negative Prompt</Label>
                                <Input
                                  placeholder="e.g., Avoid clutter, no text"
                                  value={generationParams.negativePrompt}
                                  onChange={(e) =>
                                    setGenerationParams((prev) => ({ ...prev, negativePrompt: e.target.value }))
                                  }
                                  data-testid="input-negative-prompt"
                                />
                              </div>
                              <Button size="sm" className="w-full gap-2" data-testid="button-generate-images">
                                <Wand2 className="h-3 w-3" /> Generate Images
                              </Button>
                            </AccordionContent>
                          </AccordionItem>

                          <AccordionItem value="videos">
                            <AccordionTrigger className="text-sm py-2" data-testid="accordion-videos">
                              <div className="flex items-center gap-2">
                                <Video className="h-4 w-4" />
                                Videos
                              </div>
                            </AccordionTrigger>
                            <AccordionContent className="space-y-3 pt-2">
                              <div className="space-y-2">
                                <Label className="text-xs">Duration (seconds)</Label>
                                <Select defaultValue="30">
                                  <SelectTrigger data-testid="select-duration">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="10">10s Teaser</SelectItem>
                                    <SelectItem value="30">30s Standard</SelectItem>
                                    <SelectItem value="60">60s Extended</SelectItem>
                                    <SelectItem value="120">2min Full</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Frame Rate</Label>
                                <Select defaultValue="30">
                                  <SelectTrigger data-testid="select-framerate">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="24">24 fps (Cinematic)</SelectItem>
                                    <SelectItem value="30">30 fps (Standard)</SelectItem>
                                    <SelectItem value="60">60 fps (Smooth)</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Animation Type</Label>
                                <Select defaultValue="walkthrough">
                                  <SelectTrigger data-testid="select-animation-type">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="walkthrough">Virtual Walkthrough</SelectItem>
                                    <SelectItem value="flythrough">Fly-through</SelectItem>
                                    <SelectItem value="turntable">360 Turntable</SelectItem>
                                    <SelectItem value="transitions">Scene Transitions</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <Button size="sm" className="w-full gap-2" data-testid="button-generate-videos">
                                <Wand2 className="h-3 w-3" /> Generate Video
                              </Button>
                            </AccordionContent>
                          </AccordionItem>

                          <AccordionItem value="3d">
                            <AccordionTrigger className="text-sm py-2" data-testid="accordion-3d">
                              <div className="flex items-center gap-2">
                                <Cuboid className="h-4 w-4" />
                                3D Models
                              </div>
                            </AccordionTrigger>
                            <AccordionContent className="space-y-3 pt-2">
                              <div className="space-y-2">
                                <Label className="text-xs">Detail Level</Label>
                                <Select defaultValue="high">
                                  <SelectTrigger data-testid="select-detail-level">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="low">Low-poly (Preview)</SelectItem>
                                    <SelectItem value="medium">Medium (Web)</SelectItem>
                                    <SelectItem value="high">High-poly (Render)</SelectItem>
                                    <SelectItem value="ultra">Ultra (Production)</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Export Format</Label>
                                <Select defaultValue="glb">
                                  <SelectTrigger data-testid="select-3d-format">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="glb">GLB (Universal)</SelectItem>
                                    <SelectItem value="obj">OBJ + MTL</SelectItem>
                                    <SelectItem value="fbx">FBX (Animation)</SelectItem>
                                    <SelectItem value="usdz">USDZ (AR/VR)</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Include Rigging</Label>
                                <Select defaultValue="none">
                                  <SelectTrigger data-testid="select-rigging">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="none">No Rigging</SelectItem>
                                    <SelectItem value="basic">Basic (Movable Parts)</SelectItem>
                                    <SelectItem value="full">Full (Simulation Ready)</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <Button size="sm" className="w-full gap-2" data-testid="button-generate-3d">
                                <Wand2 className="h-3 w-3" /> Generate 3D Model
                              </Button>
                            </AccordionContent>
                          </AccordionItem>

                          <AccordionItem value="cad">
                            <AccordionTrigger className="text-sm py-2" data-testid="accordion-cad">
                              <div className="flex items-center gap-2">
                                <FileCode className="h-4 w-4" />
                                CAD Files
                              </div>
                            </AccordionTrigger>
                            <AccordionContent className="space-y-3 pt-2">
                              <div className="space-y-2">
                                <Label className="text-xs">Export Format</Label>
                                <Select defaultValue="step">
                                  <SelectTrigger data-testid="select-cad-format">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="step">STEP (Manufacturing)</SelectItem>
                                    <SelectItem value="stl">STL (3D Printing)</SelectItem>
                                    <SelectItem value="dwg">DWG (AutoCAD)</SelectItem>
                                    <SelectItem value="ifc">IFC (BIM)</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Precision</Label>
                                <Select defaultValue="high">
                                  <SelectTrigger data-testid="select-cad-precision">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="standard">Standard (1mm)</SelectItem>
                                    <SelectItem value="high">High (0.1mm)</SelectItem>
                                    <SelectItem value="precision">Precision (0.01mm)</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label className="text-xs">Include Layers</Label>
                                <Select defaultValue="full">
                                  <SelectTrigger data-testid="select-cad-layers">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="minimal">Minimal (Outline Only)</SelectItem>
                                    <SelectItem value="standard">Standard (Key Elements)</SelectItem>
                                    <SelectItem value="full">Full (Construction Ready)</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <Button size="sm" className="w-full gap-2" data-testid="button-generate-cad">
                                <Wand2 className="h-3 w-3" /> Generate CAD
                              </Button>
                            </AccordionContent>
                          </AccordionItem>
                        </Accordion>
                      </TabsContent>

                      <TabsContent value="category" className="space-y-4 mt-0">
                        {category === "stage-design" && (
                          <div className="space-y-4">
                            <div className="flex items-center gap-2 text-sm font-medium">
                              <Theater className="h-4 w-4" /> Stage Design Parameters
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Audience Layout</Label>
                              <Input
                                placeholder="e.g., Thrust stage, 500 seats"
                                value={generationParams.audienceLayout}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, audienceLayout: e.target.value }))
                                }
                                data-testid="input-audience-layout"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Props / Elements</Label>
                              <Input
                                placeholder="e.g., Trap doors, rotating platforms"
                                value={generationParams.props}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, props: e.target.value }))
                                }
                                data-testid="input-props"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Performance Integration</Label>
                              <Input
                                placeholder="e.g., Central ramp for entrances"
                                value={generationParams.performanceIntegration}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, performanceIntegration: e.target.value }))
                                }
                                data-testid="input-performance"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs flex items-center gap-1">
                                <Volume2 className="h-3 w-3" /> Sound / Tech Specs
                              </Label>
                              <Input
                                placeholder="e.g., Speaker placements, projection mapping"
                                value={generationParams.soundTechSpecs}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, soundTechSpecs: e.target.value }))
                                }
                                data-testid="input-sound-tech"
                              />
                            </div>
                          </div>
                        )}

                        {category === "film-scenography" && (
                          <div className="space-y-4">
                            <div className="flex items-center gap-2 text-sm font-medium">
                              <Film className="h-4 w-4" /> Film Scenography Parameters
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Scene Narrative</Label>
                              <Textarea
                                placeholder="e.g., Post-apocalyptic chase sequence"
                                value={generationParams.sceneNarrative}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, sceneNarrative: e.target.value }))
                                }
                                className="min-h-[60px]"
                                data-testid="input-scene-narrative"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs flex items-center gap-1">
                                <Camera className="h-3 w-3" /> Camera Movements
                              </Label>
                              <Input
                                placeholder="e.g., Dolly zoom, overhead pan"
                                value={generationParams.cameraMovements}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, cameraMovements: e.target.value }))
                                }
                                data-testid="input-camera-movements"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Set Dressing</Label>
                              <Input
                                placeholder="e.g., Weathered props, practical effects"
                                value={generationParams.setDressing}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, setDressing: e.target.value }))
                                }
                                data-testid="input-set-dressing"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Time of Day / Effects</Label>
                              <Select
                                value={generationParams.timeOfDay}
                                onValueChange={(value) =>
                                  setGenerationParams((prev) => ({ ...prev, timeOfDay: value }))
                                }
                              >
                                <SelectTrigger data-testid="select-time-of-day">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {timeOfDayOptions.map((opt) => (
                                    <SelectItem key={opt} value={opt} className="capitalize">
                                      {opt.replace("-", " ")}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                        )}

                        {category === "interior-design" && (
                          <div className="space-y-4">
                            <div className="flex items-center gap-2 text-sm font-medium">
                              <Home className="h-4 w-4" /> Interior Design Parameters
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Room Type / Function</Label>
                              <Input
                                placeholder="e.g., Living room, office"
                                value={generationParams.roomType}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, roomType: e.target.value }))
                                }
                                data-testid="input-room-type"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs flex items-center gap-1">
                                <Sofa className="h-3 w-3" /> Furniture / Fixtures
                              </Label>
                              <Input
                                placeholder="e.g., Sofa, lighting fixtures"
                                value={generationParams.furniture}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, furniture: e.target.value }))
                                }
                                data-testid="input-furniture"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Spatial Flow</Label>
                              <Input
                                placeholder="e.g., Open plan, zoning for privacy"
                                value={generationParams.spatialFlow}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, spatialFlow: e.target.value }))
                                }
                                data-testid="input-spatial-flow"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs flex items-center gap-1">
                                <TreeDeciduous className="h-3 w-3" /> Sustainability
                              </Label>
                              <Input
                                placeholder="e.g., Recycled wood, energy-efficient"
                                value={generationParams.sustainability}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, sustainability: e.target.value }))
                                }
                                data-testid="input-sustainability"
                              />
                            </div>
                          </div>
                        )}

                        {category === "architecture-concept" && (
                          <div className="space-y-4">
                            <div className="flex items-center gap-2 text-sm font-medium">
                              <Building2 className="h-4 w-4" /> Architecture Parameters
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Building Type</Label>
                              <Input
                                placeholder="e.g., Museum, residential tower"
                                value={generationParams.buildingType}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, buildingType: e.target.value }))
                                }
                                data-testid="input-building-type"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Site Context</Label>
                              <Input
                                placeholder="e.g., Urban lot, mountainous terrain"
                                value={generationParams.siteContext}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, siteContext: e.target.value }))
                                }
                                data-testid="input-site-context"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Structural Elements</Label>
                              <Input
                                placeholder="e.g., Cantilever beams, green roofs"
                                value={generationParams.structuralElements}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, structuralElements: e.target.value }))
                                }
                                data-testid="input-structural-elements"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Zoning / Regulations</Label>
                              <Input
                                placeholder="e.g., Height limits, accessibility"
                                value={generationParams.zoningRegulations}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, zoningRegulations: e.target.value }))
                                }
                                data-testid="input-zoning"
                              />
                            </div>
                          </div>
                        )}

                        {category === "set-design" && (
                          <div className="space-y-4">
                            <div className="flex items-center gap-2 text-sm font-medium">
                              <Clapperboard className="h-4 w-4" /> Set Design Parameters
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Props / Elements</Label>
                              <Input
                                placeholder="e.g., LED displays, modular panels"
                                value={generationParams.props}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, props: e.target.value }))
                                }
                                data-testid="input-set-props"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs">Audience Layout</Label>
                              <Input
                                placeholder="e.g., Festival, arena seating"
                                value={generationParams.audienceLayout}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, audienceLayout: e.target.value }))
                                }
                                data-testid="input-set-audience"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-xs flex items-center gap-1">
                                <Volume2 className="h-3 w-3" /> Sound / Tech Specs
                              </Label>
                              <Input
                                placeholder="e.g., Speaker arrays, lighting rigs"
                                value={generationParams.soundTechSpecs}
                                onChange={(e) =>
                                  setGenerationParams((prev) => ({ ...prev, soundTechSpecs: e.target.value }))
                                }
                                data-testid="input-set-sound-tech"
                              />
                            </div>
                          </div>
                        )}

                        <p className="text-xs text-muted-foreground text-center pt-2">
                          Select a category to see specific parameters
                        </p>
                      </TabsContent>

                      <TabsContent value="spatial" className="space-y-4 mt-0">
                        <div className="space-y-2">
                          <Label>Dimensions (meters)</Label>
                          <div className="grid grid-cols-3 gap-2">
                            <div>
                              <Label className="text-xs text-muted-foreground">Width</Label>
                              <Input
                                type="number"
                                placeholder="0"
                                value={spatialConstraints.width || ""}
                                onChange={(e) =>
                                  setSpatialConstraints((prev) => ({
                                    ...prev,
                                    width: e.target.value ? parseFloat(e.target.value) : undefined,
                                  }))
                                }
                                data-testid="input-width"
                              />
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground">Depth</Label>
                              <Input
                                type="number"
                                placeholder="0"
                                value={spatialConstraints.depth || ""}
                                onChange={(e) =>
                                  setSpatialConstraints((prev) => ({
                                    ...prev,
                                    depth: e.target.value ? parseFloat(e.target.value) : undefined,
                                  }))
                                }
                                data-testid="input-depth"
                              />
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground">Height</Label>
                              <Input
                                type="number"
                                placeholder="0"
                                value={spatialConstraints.height || ""}
                                onChange={(e) =>
                                  setSpatialConstraints((prev) => ({
                                    ...prev,
                                    height: e.target.value ? parseFloat(e.target.value) : undefined,
                                  }))
                                }
                                data-testid="input-height"
                              />
                            </div>
                          </div>
                        </div>

                        <div className="space-y-2">
                          <Label className="text-xs text-muted-foreground">Audience Capacity</Label>
                          <Input
                            type="number"
                            placeholder="0"
                            value={spatialConstraints.audienceCapacity || ""}
                            onChange={(e) =>
                              setSpatialConstraints((prev) => ({
                                ...prev,
                                audienceCapacity: e.target.value ? parseInt(e.target.value) : undefined,
                              }))
                            }
                            data-testid="input-capacity"
                          />
                        </div>
                      </TabsContent>
                    </Tabs>

                    <Separator className="my-4" />

                    <Button 
                      className="w-full" 
                      onClick={() => setSettingsOpen(false)}
                      data-testid="button-close-settings"
                    >
                      Done
                    </Button>
                  </div>
                </ScrollArea>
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
