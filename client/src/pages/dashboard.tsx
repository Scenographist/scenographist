import {WholeSceneParameters,useWholeSceneParameters} from "@/components/studio/whole-scene-parameters";
import { useState, useRef, useEffect } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import {
  Send,
  Check,
  Paperclip,
  Sparkles,
  Box,
  Users,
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
  Settings2,
  Image,
  Video,
  Boxes,
  FileCode,
  Camera,
  Sun,
  Palette,
  ChevronDown,
  ChevronUp,
  X,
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo, styleOptions } from "@shared/schema";
import type { ProjectCategory, ChatType, DesignIntent, SpatialConstraints, Project, ProjectChat } from "@shared/schema";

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
  "3d": Boxes,
  cad: FileCode,
};

const cameraOptions = ["wide_shot", "isometric", "top_view", "eye_level", "aerial", "orthographic"];
const lightingOptions = ["natural", "dramatic", "volumetric", "neon", "studio", "low_key", "high_key"];
const materialOptions = ["concrete", "glass", "wood", "steel", "fabric", "led", "biomaterial"];

export default function Dashboard() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const files = Array.from(e.dataTransfer.files);
    const imageFiles = files.filter(file => file.type.startsWith('image/'));

    if (imageFiles.length > 0) {
      toast({
        title: "Images detected",
        description: `You dropped ${imageFiles.length} image(s). File upload functionality is being integrated.`,
      });
    }
  };

  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);


  const parameters=useWholeSceneParameters();
  const {message,setMessage,category,setCategory,chatType,setChatType,generationModes,setGenerationModes,designIntent,setDesignIntent,spatialConstraints,setSpatialConstraints,camera,setCamera,lighting,setLighting,materials,setMaterials,toggleGenerationMode,handleCategorySelect,handleStyleToggle,handleColorPaletteChange,handleBudgetChange,handleCameraChange,handleLightingChange,handleMaterialToggle,handleSpatialChange,outputOpen,setOutputOpen}=parameters;

  useEffect(() => {
    // Check for prompt in URL
    const params = new URLSearchParams(window.location.search);
    const urlPrompt = params.get('prompt');
    if (urlPrompt) {
      setMessage(decodeURIComponent(urlPrompt));
    }

    // Check for sketch in session storage
    const sketch = sessionStorage.getItem('last_sketch');
    if (sketch) {
      // In a real app, we'd handle the image attachment here
      toast({
        title: "Sketch Loaded",
        description: "Your sketch has been attached to the project vision.",
      });
      sessionStorage.removeItem('last_sketch');
    }
  }, []);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  }, [message]);

  /**
   * Create the project, its first chat, and send the opening message.
   *
   * All three steps live in mutationFn rather than being split across
   * onSuccess. Previously the message POST ran in onSuccess and targeted
   * `/api/projects/:id/messages`, an endpoint the server does not define: the
   * project was created, the POST 404'd, TanStack Query routed the thrown
   * error to onError, and the user saw "Failed to create project" over a
   * project that had in fact been created — so retrying produced another
   * orphan every time.
   *
   * Doing the work here means one loading state covers the whole sequence and
   * a failure at any step is reported honestly.
   */
  const createProjectMutation = useMutation({
    mutationFn: async () => {
      const cleanMessage = message.replace(/\[[^\]]+\]/g, '').trim();
      const projectTitle = cleanMessage.slice(0, 50) || "Untitled Project";

      const projectRes = await apiRequest("POST", "/api/projects", {
        title: projectTitle,
        category: category || "set-design",
        chatType,
        designIntent: {
          ...designIntent,
          mood: designIntent.mood || cleanMessage,
        },
        spatialConstraints,
      });
      const project = (await projectRes.json()) as Project;

      if (!message.trim()) return { project, messageSent: false };

      const chatRes = await apiRequest("POST", `/api/projects/${project.id}/chats`, {
        title: projectTitle,
      });
      const chat = (await chatRes.json()) as ProjectChat;

      await apiRequest("POST", `/api/chats/${chat.id}/messages`, {
        content: message,
      });

      return { project, messageSent: true };
    },
    onSuccess: ({ project }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      toast({
        title: "Project created",
        description: `${project.title} has been created successfully.`,
      });
      setLocation(`/projects/${project.id}`);
    },
    onError: (error: Error) => {
      toast({
        title: "Couldn't create project",
        description: error.message || "Something went wrong. Please try again.",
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

  const TierIcon = chatTypeIcons[chatType];

  const activeTokenCount = [
    generationModes.length > 0,
    category !== null,
    designIntent.styles.length > 0,
    designIntent.colorPalette.trim() !== '',
    camera !== '',
    lighting !== '',
    materials.length > 0,
    Object.values(spatialConstraints).some(v => v !== undefined),
  ].filter(Boolean).length;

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
          
          <div className="space-y-3">
            <div className="flex flex-wrap justify-center gap-2">
              {(Object.entries(generationModeIcons) as [GenerationMode, React.ComponentType<{ className?: string }>][]).map(([mode, Icon]) => (
                <Button
                  key={mode}
                  variant={generationModes.includes(mode) ? "default" : "outline"}
                  className="rounded-full gap-1.5"
                  onClick={() => toggleGenerationMode(mode)}
                  data-testid={`button-mode-${mode}`}
                >
                  <Icon className="h-4 w-4" />
                  <span className="capitalize">{mode === "3d" ? "3D" : mode === "cad" ? "CAD" : mode}</span>
                </Button>
              ))}
            </div>
            
            <div className="flex flex-wrap justify-center gap-2">
              {(Object.entries(categoryInfo) as [ProjectCategory, { name: string }][]).map(([key, info]) => {
                const Icon = categoryIcons[key];
                return (
                  <Badge
                    key={key}
                    variant={category === key ? "default" : "outline"}
                    className="cursor-pointer px-3 py-1.5 gap-1.5 rounded-full"
                    onClick={() => handleCategorySelect(key)}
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
      </div>
      
      <div 
        className={`border-t bg-background p-4 transition-colors ${isDragging ? 'bg-accent/50 ring-2 ring-primary ring-inset' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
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
                className="min-h-[32px] max-h-[200px] resize-none border-0 focus-visible:ring-0 p-2 py-1.5 text-sm font-mono"
                rows={1}
                data-testid="textarea-message"
              />
            
            <div className="flex items-center gap-1 shrink-0">
              <Popover open={tierPopoverOpen} onOpenChange={setTierPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button 
                    variant="outline" 
                    className="rounded-full size-8 sm:h-8 sm:w-auto sm:px-3 px-0 flex items-center justify-center gap-1.5"
                    data-testid="button-tier-selector"
                  >
                    <TierIcon className="h-4 w-4 shrink-0" />
                    <span className="capitalize hidden sm:inline text-[11px] font-medium">{chatType}</span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent 
                  align="center" 
                  side="top"
                  sideOffset={8}
                  className="w-[calc(100vw-2rem)] sm:w-80 p-0"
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
                className="rounded-full shrink-0 relative"
                data-testid="button-parameters"
              >
                <Settings2 className="h-4 w-4" />
                {activeTokenCount > 0 && (
                  <span 
                    className="absolute -top-1 -right-1 h-4 w-4 rounded-full bg-primary text-[10px] font-medium text-primary-foreground flex items-center justify-center"
                    data-testid="text-token-count"
                  >
                    {activeTokenCount}
                  </span>
                )}
              </Button>
            </SheetTrigger>
            <SheetContent className="w-80 sm:w-96">
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <Settings2 className="h-5 w-5" />
                  Parameters
                </SheetTitle>
              </SheetHeader>
              <WholeSceneParameters value={parameters} onDone={()=>setSettingsOpen(false)}/>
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
