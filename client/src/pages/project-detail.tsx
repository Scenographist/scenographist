import { useState } from "react";
import { useRoute, Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  Settings,
  Download,
  History,
  FileText,
  Image,
  Box,
  RefreshCw,
  Upload,
  Clapperboard,
  Theater,
  Film,
  Home,
  Building2,
  Loader2,
  Settings2,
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
  Users,
  ListTodo,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ChatMessage } from "@/components/chat/chat-message";
import { ChatInput } from "@/components/chat/chat-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Tabs as SettingsTabs, TabsContent as SettingsTabsContent, TabsList as SettingsTabsList, TabsTrigger as SettingsTabsTrigger } from "@/components/ui/tabs";
import { Slider } from "@/components/ui/slider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo, styleOptions } from "@shared/schema";
import type { Project, ProjectChat, ChatMessage as ChatMessageType, ProjectVersion, ProjectCategory, FileAttachment, DesignIntent, SpatialConstraints } from "@shared/schema";

const categoryIcons: Record<ProjectCategory, React.ComponentType<{ className?: string }>> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};

export default function ProjectDetail() {
  const [, params] = useRoute("/projects/:id");
  const projectId = params?.id;
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("history");
  const [chatLayout, setChatLayout] = useState<"standard" | "compact" | "focused">("standard");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  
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
    width: "",
    depth: "",
    height: "",
    audienceCapacity: "",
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

  const { data: project, isLoading: projectLoading } = useQuery<Project>({
    queryKey: ["/api/projects", projectId],
    enabled: !!projectId,
  });

  const { data: projectChats = [], isLoading: chatsLoading } = useQuery<ProjectChat[]>({
    queryKey: ["/api/projects", projectId, "chats"],
    enabled: !!projectId,
  });

  const { data: messages = [], isLoading: messagesLoading } = useQuery<ChatMessageType[]>({
    queryKey: ["/api/chats", selectedChatId, "messages"],
    enabled: !!selectedChatId,
  });

  const { data: versions = [] } = useQuery<ProjectVersion[]>({
    queryKey: ["/api/projects", projectId, "versions"],
    enabled: !!projectId,
  });

  const createChatMutation = useMutation({
    mutationFn: async (title: string) => {
      const response = await apiRequest("POST", `/api/projects/${projectId}/chats`, { title });
      return response.json();
    },
    onSuccess: (newChat: ProjectChat) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "chats"] });
      setSelectedChatId(newChat.id);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to create chat. Please try again.",
        variant: "destructive",
      });
    },
  });

  const sendMessageMutation = useMutation({
    mutationFn: async ({ content, attachments }: { content: string; attachments?: FileAttachment[] }) => {
      const response = await apiRequest("POST", `/api/chats/${selectedChatId}/messages`, {
        content,
        attachments,
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/chats", selectedChatId, "messages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "chats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to send message. Please try again.",
        variant: "destructive",
      });
    },
  });

  const handleSendMessage = (content: string, attachments?: FileAttachment[]) => {
    sendMessageMutation.mutate({ content, attachments });
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  };

  if (projectLoading) {
    return (
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="border-b px-4 py-3 flex items-center gap-4">
          <Skeleton className="h-10 w-10 rounded-md" />
          <div>
            <Skeleton className="h-5 w-48 mb-1" />
            <Skeleton className="h-4 w-32" />
          </div>
        </div>
        <div className="flex-1 p-4">
          <div className="space-y-4 max-w-3xl mx-auto">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 w-full" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8">
        <h2 className="text-xl font-semibold mb-2">Project not found</h2>
        <p className="text-muted-foreground mb-4">
          The project you're looking for doesn't exist.
        </p>
        <Link href="/projects">
          <Button>Back to Projects</Button>
        </Link>
      </div>
    );
  }

  const Icon = categoryIcons[project.category];
  const chatInfo = chatTypeInfo[project.chatType];

  const allOutputs = messages
    .filter((m) => m.outputs && m.outputs.length > 0)
    .flatMap((m) => m.outputs!);

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="border-b px-4 py-3 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/projects">
            <Button variant="ghost" size="icon" data-testid="button-back">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center shrink-0">
            <Icon className="h-5 w-5 text-muted-foreground" />
          </div>
          <div className="min-w-0">
            <h1 className="font-semibold truncate">{project.title}</h1>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span>{categoryInfo[project.category].name}</span>
              <span className="text-xs">•</span>
              <Badge variant="outline" className="text-xs">
                {chatInfo.name}
              </Badge>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" className="gap-2" data-testid="button-export">
            <Download className="h-4 w-4" />
            Export
          </Button>
          <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" data-testid="button-settings">
                <Settings2 className="h-4 w-4" />
              </Button>
            </SheetTrigger>
            <SheetContent className="w-[340px] sm:w-[420px] p-0">
              <SheetHeader className="px-4 pt-4 pb-2">
                <SheetTitle>Generation Settings</SheetTitle>
              </SheetHeader>
              <ScrollArea className="h-[calc(100vh-80px)]">
                <div className="px-4 pb-4">
                  <SettingsTabs defaultValue="common" className="w-full">
                    <SettingsTabsList className="grid w-full grid-cols-4 mb-4">
                      <SettingsTabsTrigger value="common" className="text-xs gap-1" data-testid="tab-common">
                        <Wand2 className="h-3 w-3" />
                        <span className="hidden sm:inline">Common</span>
                      </SettingsTabsTrigger>
                      <SettingsTabsTrigger value="assets" className="text-xs gap-1" data-testid="tab-assets">
                        <Image className="h-3 w-3" />
                        <span className="hidden sm:inline">Assets</span>
                      </SettingsTabsTrigger>
                      <SettingsTabsTrigger value="category" className="text-xs gap-1" data-testid="tab-category">
                        <Layers className="h-3 w-3" />
                        <span className="hidden sm:inline">Category</span>
                      </SettingsTabsTrigger>
                      <SettingsTabsTrigger value="spatial" className="text-xs gap-1" data-testid="tab-spatial">
                        <Cuboid className="h-3 w-3" />
                        <span className="hidden sm:inline">Spatial</span>
                      </SettingsTabsTrigger>
                    </SettingsTabsList>

                    <SettingsTabsContent value="assets" className="space-y-4 mt-0">
                      <Accordion type="multiple" defaultValue={["images"]} className="w-full">
                        <AccordionItem value="uploads">
                          <AccordionTrigger className="text-sm py-2" data-testid="accordion-uploads">
                            <div className="flex items-center gap-2">
                              <Upload className="h-4 w-4" />
                              Uploads
                            </div>
                          </AccordionTrigger>
                          <AccordionContent className="space-y-3 pt-2">
                            <div 
                              className="border-2 border-dashed rounded-lg p-6 flex flex-col items-center justify-center gap-2 hover:bg-muted/50 transition-colors cursor-pointer"
                              onClick={() => document.getElementById('sidebar-file-upload')?.click()}
                              data-testid="sidebar-upload-zone"
                            >
                              <Upload className="h-8 w-8 text-muted-foreground" />
                              <div className="text-center">
                                <p className="text-sm font-medium">Upload a file</p>
                                <p className="text-xs text-muted-foreground">Drag and drop or click to browse</p>
                              </div>
                              <input 
                                id="sidebar-file-upload"
                                type="file" 
                                className="hidden" 
                                onChange={(e) => {
                                  if (e.target.files && e.target.files.length > 0) {
                                    toast({
                                      title: "File Uploaded",
                                      description: `${e.target.files[0].name} has been added to your project assets.`,
                                    });
                                  }
                                }}
                              />
                            </div>
                          </AccordionContent>
                        </AccordionItem>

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
                    </SettingsTabsContent>

                    <SettingsTabsContent value="common" className="space-y-4 mt-0">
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

                      <Separator />

                      <div className="space-y-2">
                        <Label className="text-xs font-medium">Current Project Styles</Label>
                        <div className="flex flex-wrap gap-1">
                          {project?.designIntent.styles.map((style) => (
                            <Badge key={style} variant="secondary" className="text-xs capitalize">
                              {style}
                            </Badge>
                          ))}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {project?.designIntent.mood}
                        </p>
                      </div>
                    </SettingsTabsContent>

                    <SettingsTabsContent value="category" className="space-y-4 mt-0">
                      {project?.category === "stage-design" && (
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

                      {project?.category === "film-scenography" && (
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

                      {project?.category === "interior-design" && (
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

                      {project?.category === "architecture-concept" && (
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

                      {project?.category === "set-design" && (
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
                        Category-specific parameters for {project ? categoryInfo[project.category].name : "your project"}
                      </p>
                    </SettingsTabsContent>

                    <SettingsTabsContent value="spatial" className="space-y-4 mt-0">
                      <div className="flex items-center gap-2 text-sm font-medium">
                        <Cuboid className="h-4 w-4" /> Spatial Dimensions
                      </div>
                      
                      <div className="grid grid-cols-3 gap-2">
                        <div className="space-y-1">
                          <Label className="text-xs">Width (m)</Label>
                          <Input
                            type="number"
                            placeholder="0"
                            value={generationParams.width}
                            onChange={(e) =>
                              setGenerationParams((prev) => ({ ...prev, width: e.target.value }))
                            }
                            data-testid="input-width"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Depth (m)</Label>
                          <Input
                            type="number"
                            placeholder="0"
                            value={generationParams.depth}
                            onChange={(e) =>
                              setGenerationParams((prev) => ({ ...prev, depth: e.target.value }))
                            }
                            data-testid="input-depth"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Height (m)</Label>
                          <Input
                            type="number"
                            placeholder="0"
                            value={generationParams.height}
                            onChange={(e) =>
                              setGenerationParams((prev) => ({ ...prev, height: e.target.value }))
                            }
                            data-testid="input-height"
                          />
                        </div>
                      </div>

                      <Separator />

                      <div className="space-y-2">
                        <Label className="text-xs flex items-center gap-2">
                          <Users className="h-3 w-3" /> Audience / Occupancy
                        </Label>
                        <Input
                          type="number"
                          placeholder="e.g., 500"
                          value={generationParams.audienceCapacity}
                          onChange={(e) =>
                            setGenerationParams((prev) => ({ ...prev, audienceCapacity: e.target.value }))
                          }
                          data-testid="input-audience-capacity"
                        />
                        <p className="text-xs text-muted-foreground">
                          Maximum capacity for the space
                        </p>
                      </div>

                      <p className="text-xs text-muted-foreground text-center pt-2">
                        Physical dimensions help AI generate accurate scale
                      </p>
                    </SettingsTabsContent>
                  </SettingsTabs>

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
      </div>

      <div className="flex-1 flex overflow-hidden">
        <div className="flex-1 flex flex-col min-w-0">
          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col overflow-hidden">
            <div className="border-b px-4 shrink-0">
              <TabsList className="h-11">
                <TabsTrigger value="history" data-testid="tab-history">History</TabsTrigger>
                <TabsTrigger value="outputs" data-testid="tab-outputs">AI Outputs</TabsTrigger>
                <TabsTrigger value="cad" data-testid="tab-cad">CAD</TabsTrigger>
                <TabsTrigger value="versions" data-testid="tab-versions">Versions</TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="history" className="flex-1 flex overflow-hidden m-0">
              <div className="w-64 border-r bg-muted/30 flex flex-col shrink-0">
                <div className="p-3 border-b flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Chats</h3>
                  <Button 
                    size="sm" 
                    variant="ghost"
                    className="gap-1"
                    onClick={() => createChatMutation.mutate("New Chat")}
                    disabled={createChatMutation.isPending}
                    data-testid="button-new-chat"
                  >
                    {createChatMutation.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <>
                        <span className="text-lg leading-none">+</span>
                        New
                      </>
                    )}
                  </Button>
                </div>
                <ScrollArea className="flex-1">
                  <div className="p-2 space-y-1">
                    {chatsLoading ? (
                      <div className="space-y-2 p-2">
                        <Skeleton className="h-10 w-full" />
                        <Skeleton className="h-10 w-full" />
                        <Skeleton className="h-10 w-full" />
                      </div>
                    ) : projectChats.length === 0 ? (
                      <div className="text-center py-8 text-muted-foreground text-sm">
                        <p>No chats yet</p>
                        <p className="mt-1">Click "+ New" to start a conversation</p>
                      </div>
                    ) : (
                      projectChats.map((chat) => (
                        <Button
                          key={chat.id}
                          variant={selectedChatId === chat.id ? "secondary" : "ghost"}
                          className="w-full justify-start text-left h-auto py-2 px-3"
                          onClick={() => setSelectedChatId(chat.id)}
                          data-testid={`chat-item-${chat.id}`}
                        >
                          <div className="flex flex-col items-start min-w-0 w-full">
                            <span className="truncate w-full font-medium">{chat.title}</span>
                            <span className="text-xs text-muted-foreground">
                              {new Date(chat.updatedAt).toLocaleDateString()}
                            </span>
                          </div>
                        </Button>
                      ))
                    )}
                  </div>
                </ScrollArea>
              </div>

              <div className="flex-1 flex flex-col overflow-hidden bg-background">
                {selectedChatId ? (
                  <>
                    <div className="border-b px-4 py-3 flex items-center justify-between gap-2">
                      <div>
                        <h3 className="font-semibold">
                          {projectChats.find(c => c.id === selectedChatId)?.title || "Chat"}
                        </h3>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button 
                          variant={chatLayout === "standard" ? "secondary" : "ghost"}
                          size="sm" 
                          onClick={() => setChatLayout("standard")}
                        >
                          <Layers className="h-4 w-4" />
                        </Button>
                        <Button 
                          variant={chatLayout === "compact" ? "secondary" : "ghost"}
                          size="sm" 
                          onClick={() => setChatLayout("compact")}
                        >
                          <ListTodo className="h-4 w-4" />
                        </Button>
                        <Button 
                          variant={chatLayout === "focused" ? "secondary" : "ghost"}
                          size="sm" 
                          onClick={() => setChatLayout("focused")}
                        >
                          <Eye className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                    <ScrollArea className="flex-1 p-4">
                      <div className={`space-y-6 max-w-4xl mx-auto ${chatLayout === 'compact' ? 'space-y-2' : ''}`}>
                        {messagesLoading ? (
                          <div className="space-y-4">
                            <Skeleton className="h-20 w-full" />
                            <Skeleton className="h-32 w-full" />
                          </div>
                        ) : messages.length === 0 ? (
                          <div className="text-center py-16 text-muted-foreground">
                            <p>No messages yet</p>
                            <p className="text-sm mt-1">Start typing to begin the conversation</p>
                          </div>
                        ) : (
                          messages.map((message) => (
                            <ChatMessage key={message.id} message={message} layout={chatLayout} />
                          ))
                        )}
                      </div>
                    </ScrollArea>
                    <ChatInput
                      chatType={project.chatType}
                      onSendMessage={handleSendMessage}
                      disabled={sendMessageMutation.isPending}
                    />
                  </>
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
                    <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                      <History className="h-8 w-8" />
                    </div>
                    <h3 className="text-lg font-medium mb-2">Select a chat</h3>
                    <p className="text-sm text-center max-w-xs">
                      Choose a chat from the list or create a new one to start a conversation
                    </p>
                    <Button
                      className="mt-4"
                      onClick={() => createChatMutation.mutate("New Chat")}
                      disabled={createChatMutation.isPending}
                      data-testid="button-create-first-chat"
                    >
                      {createChatMutation.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                      ) : null}
                      Create New Chat
                    </Button>
                  </div>
                )}
              </div>
            </TabsContent>

            <TabsContent value="outputs" className="flex-1 overflow-auto m-0">
              <div className="max-w-5xl mx-auto p-4">
                {allOutputs.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                      <Image className="h-8 w-8 text-muted-foreground" />
                    </div>
                    <h3 className="text-lg font-medium mb-2">No outputs yet</h3>
                    <p className="text-muted-foreground">
                      Start a conversation to generate AI outputs
                    </p>
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 max-w-5xl mx-auto">
                    {allOutputs.map((output) => (
                      <Card key={output.id} className="overflow-hidden">
                        <div className="aspect-video bg-muted relative">
                          {output.type === "image" && (
                            <img
                              src={output.url}
                              alt={output.prompt}
                              className="w-full h-full object-cover"
                            />
                          )}
                          {output.type !== "image" && (
                            <div className="flex items-center justify-center h-full">
                              <Box className="h-12 w-12 text-muted-foreground" />
                            </div>
                          )}
                          <Badge className="absolute top-2 right-2">
                            {output.type.toUpperCase()}
                          </Badge>
                        </div>
                        <CardContent className="p-3">
                          <p className="text-sm text-muted-foreground truncate">
                            {output.prompt}
                          </p>
                          <div className="flex items-center justify-between mt-2">
                            <span className="text-xs text-muted-foreground">
                              {output.resolution || output.format}
                            </span>
                            <Button variant="ghost" size="sm">
                              <Download className="h-3 w-3 mr-1" />
                              Download
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </div>
            </TabsContent>

            <TabsContent value="cad" className="flex-1 overflow-auto m-0">
              <div className="max-w-3xl mx-auto p-4 space-y-6">
                <Card className="border-none shadow-none bg-transparent">
                  <CardHeader className="px-0 pt-0">
                    <CardTitle className="text-lg flex items-center gap-2">
                      <Box className="h-5 w-5" />
                      CAD Outputs
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-6 px-0">
                    {project.chatType === "concept" ? (
                      <div className="text-center py-12 rounded-xl border-2 border-dashed bg-muted/30">
                        <p className="text-muted-foreground mb-4">
                          Full CAD export is limited in Concept mode.
                        </p>
                        <Badge variant="outline" className="rounded-full">
                          Upgrade to Studio or Production for full CAD
                        </Badge>
                      </div>
                    ) : (
                      <>
                        <div className="grid gap-3">
                          <Card className="hover-elevate cursor-pointer rounded-2xl overflow-hidden border-none bg-muted/50">
                            <CardContent className="p-4 flex items-center gap-4">
                              <div className="w-12 h-12 rounded-xl bg-background flex items-center justify-center shadow-sm">
                                <FileText className="h-6 w-6 text-primary" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="font-semibold truncate text-base">stage-model.dxf</p>
                                <p className="text-xs text-muted-foreground">DXF Format • 2.4 MB</p>
                              </div>
                              <Button variant="outline" size="icon" className="rounded-full h-10 w-10">
                                <Download className="h-4 w-4" />
                              </Button>
                            </CardContent>
                          </Card>
                          
                          <Card className="hover-elevate cursor-pointer rounded-2xl overflow-hidden border-none bg-muted/50">
                            <CardContent className="p-4 flex items-center gap-4">
                              <div className="w-12 h-12 rounded-xl bg-background flex items-center justify-center shadow-sm">
                                <Box className="h-6 w-6 text-primary" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="font-semibold truncate text-base">stage-model.obj</p>
                                <p className="text-xs text-muted-foreground">OBJ Format • 5.1 MB</p>
                              </div>
                              <Button variant="outline" size="icon" className="rounded-full h-10 w-10">
                                <Download className="h-4 w-4" />
                              </Button>
                            </CardContent>
                          </Card>
                        </div>

                        <div className="space-y-3 pt-2">
                          <div className="flex items-center gap-2">
                            <History className="h-4 w-4 text-muted-foreground" />
                            <h4 className="font-semibold text-sm">Geometry Description</h4>
                          </div>
                          <div className="rounded-2xl bg-muted/50 p-5 space-y-3 border-none">
                            <div className="grid grid-cols-2 gap-4">
                              <div>
                                <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-bold mb-1">Dimensions</p>
                                <p className="text-sm font-medium">{project.spatialConstraints.width || 0}m x {project.spatialConstraints.depth || 0}m x {project.spatialConstraints.height || 0}m</p>
                              </div>
                              <div>
                                <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-bold mb-1">Structure</p>
                                <p className="text-sm font-medium">12 structural components</p>
                              </div>
                            </div>
                            <Separator className="bg-background/50" />
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-bold mb-1">Primary Materials</p>
                              <div className="flex flex-wrap gap-1.5 mt-1">
                                {["Wood", "Metal", "Fabric"].map(m => (
                                  <Badge key={m} variant="secondary" className="rounded-full text-[10px] py-0 px-2 h-5 bg-background">
                                    {m}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                          </div>
                        </div>
                      </>
                    )}
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="versions" className="flex-1 overflow-auto m-0">
              <div className="max-w-3xl mx-auto p-4 space-y-4">
                {versions.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                      <History className="h-8 w-8 text-muted-foreground" />
                    </div>
                    <h3 className="text-lg font-medium mb-2">No versions yet</h3>
                    <p className="text-muted-foreground">
                      Versions will be created as you iterate on your design
                    </p>
                  </div>
                ) : (
                  versions.map((version) => (
                    <Card key={version.id}>
                      <CardContent className="p-4 flex items-center justify-between gap-4">
                        <div className="flex items-center gap-4">
                          <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
                            <span className="font-semibold">v{version.version}</span>
                          </div>
                          <div>
                            <p className="font-medium">{version.description}</p>
                            <p className="text-sm text-muted-foreground">
                              {version.modelVersion} • {formatDate(version.timestamp)}
                            </p>
                          </div>
                        </div>
                        <Button variant="outline" size="sm" className="gap-2">
                          <RefreshCw className="h-3 w-3" />
                          Restore
                        </Button>
                      </CardContent>
                    </Card>
                  ))
                )}
              </div>
            </TabsContent>
          </Tabs>
        </div>

        <div className="w-64 border-l bg-sidebar hidden lg:flex flex-col shrink-0">
          <div className="p-4 border-b">
            <h3 className="font-semibold text-sm">Project Files</h3>
          </div>
          <div className="flex-1 p-4 space-y-3">
            <div
              className="border-2 border-dashed rounded-lg p-4 text-center hover:border-primary hover:bg-primary/5 transition-colors cursor-pointer"
              data-testid="drop-zone-files"
            >
              <Upload className="h-6 w-6 mx-auto mb-2 text-muted-foreground" />
              <p className="text-xs text-muted-foreground">
                Drop files here or click to upload
              </p>
            </div>
            <p className="text-xs text-muted-foreground text-center">
              No files uploaded yet
            </p>
          </div>
          <Separator />
          <div className="p-4">
            <h3 className="font-semibold text-sm mb-3">Parameters</h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Width</span>
                <span>{project.spatialConstraints.width || "-"}m</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Depth</span>
                <span>{project.spatialConstraints.depth || "-"}m</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Height</span>
                <span>{project.spatialConstraints.height || "-"}m</span>
              </div>
              {project.spatialConstraints.audienceCapacity && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Capacity</span>
                  <span>{project.spatialConstraints.audienceCapacity}</span>
                </div>
              )}
            </div>
          </div>
          <Separator />
          <div className="p-4">
            <h3 className="font-semibold text-sm mb-3">Design Intent</h3>
            <div className="flex flex-wrap gap-1">
              {project.designIntent.styles.map((style) => (
                <Badge key={style} variant="secondary" className="text-xs capitalize">
                  {style}
                </Badge>
              ))}
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              {project.designIntent.mood}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
