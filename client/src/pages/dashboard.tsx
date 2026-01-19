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
  ChevronRight,
  HardDrive,
  Cloud,
  SlidersHorizontal,
  Settings2,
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
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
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
  
  const [message, setMessage] = useState("");
  const [category, setCategory] = useState<ProjectCategory | null>(null);
  const [chatType, setChatType] = useState<ChatType>("concept");
  const [designIntent, setDesignIntent] = useState<DesignIntent>({
    styles: [],
    mood: "",
    colorPalette: "",
    budgetLevel: "medium",
  });
  const [spatialConstraints, setSpatialConstraints] = useState<SpatialConstraints>({});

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
        category: category || "set-design",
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
                  onClick={() => setCategory(prev => prev === key ? null : key)}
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
                className="rounded-full h-10 w-10 shrink-0"
                data-testid="button-parameters"
              >
                <Settings2 className="h-4 w-4" />
              </Button>
            </SheetTrigger>
            <SheetContent className="w-80 sm:w-96">
              <SheetHeader>
                <SheetTitle>Project Settings</SheetTitle>
              </SheetHeader>
              <ScrollArea className="h-[calc(100vh-100px)] pr-4">
                <div className="space-y-6 py-4">
                  <div className="space-y-2">
                    <Label>Category</Label>
                    <div className="grid grid-cols-2 gap-2">
                      {(Object.entries(categoryInfo) as [ProjectCategory, { name: string }][]).map(([key, info]) => {
                        const Icon = categoryIcons[key];
                        return (
                          <Button
                            key={key}
                            variant={category === key ? "default" : "outline"}
                            className="justify-start gap-2 rounded-full"
                            onClick={() => setCategory(key)}
                            data-testid={`button-category-${key}`}
                          >
                            <Icon className="h-4 w-4" />
                            <span className="truncate">{info.name}</span>
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                  
                  <Separator />
                  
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
                    <Label htmlFor="colorPalette">Color Palette</Label>
                    <Input
                      id="colorPalette"
                      placeholder="e.g., Deep blues, warm golds"
                      value={designIntent.colorPalette}
                      onChange={(e) =>
                        setDesignIntent((prev) => ({ ...prev, colorPalette: e.target.value }))
                      }
                      data-testid="input-color-palette"
                    />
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
                  
                  <Separator />
                  
                  <div className="space-y-2">
                    <Label>Spatial Constraints (optional)</Label>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-xs text-muted-foreground">Width (m)</Label>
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
                        <Label className="text-xs text-muted-foreground">Depth (m)</Label>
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
                        <Label className="text-xs text-muted-foreground">Height (m)</Label>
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
                      <div>
                        <Label className="text-xs text-muted-foreground">Capacity</Label>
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
                    </div>
                  </div>
                  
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
