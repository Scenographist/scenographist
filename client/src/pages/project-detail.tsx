import { useState, useRef, useEffect } from "react";
import { useRoute, Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Settings,
  FileText,
  Image,
  Box,
  RefreshCw,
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
  Users,
  Send,
  Paperclip,
  Sparkles,
  Check,
  MoreHorizontal,
  Share,
  PanelLeft,
  Clock,
  Pencil,
  FileUp,
  PenTool,
  HardDrive,
  Cloud,
  FolderKanban,
  Pin,
  FolderInput,
  UserMinus,
  Trash2,
  ChevronRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ChatMessage } from "@/components/chat/chat-message";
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
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo, styleOptions } from "@shared/schema";
import type { Project, ProjectChat, ChatMessage as ChatMessageType, ProjectVersion, ProjectCategory, FileAttachment, ChatType } from "@shared/schema";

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

export default function ProjectDetail() {
  const [, params] = useRoute("/projects/:id");
  const projectId = params?.id;
  const { toast } = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  
  const [resourcesSidebarOpen, setResourcesSidebarOpen] = useState(false);
  const [resourcesTab, setResourcesTab] = useState<"conversations" | "sources">("conversations");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const [generationModes, setGenerationModes] = useState<GenerationMode[]>(["image"]);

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
      setPendingMessage(null);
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
      setMessage("");
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to send message. Please try again.",
        variant: "destructive",
      });
    },
  });


  useEffect(() => {
    if (projectChats.length > 0 && !selectedChatId) {
      setSelectedChatId(projectChats[0].id);
    }
  }, [projectChats, selectedChatId]);

  useEffect(() => {
    if (pendingMessage && selectedChatId && !createChatMutation.isPending) {
      sendMessageMutation.mutate({ content: pendingMessage });
      setPendingMessage(null);
    }
  }, [pendingMessage, selectedChatId, createChatMutation.isPending]);

  const handleSubmit = () => {
    if (!message.trim()) return;
    
    if (!selectedChatId) {
      setPendingMessage(message);
      createChatMutation.mutate("New Chat");
      return;
    }
    
    sendMessageMutation.mutate({ content: message });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const toggleGenerationMode = (mode: GenerationMode) => {
    setGenerationModes(prev => 
      prev.includes(mode) ? prev.filter(m => m !== mode) : [...prev, mode]
    );
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "Now";
    if (diffMins < 60) return `${diffMins} minutes ago`;
    if (diffHours < 24) return `${diffHours} hours ago`;
    if (diffDays < 7) return `${diffDays} days ago`;
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const allOutputs = messages
    .filter((m) => m.outputs && m.outputs.length > 0)
    .flatMap((m) => m.outputs!);

  if (projectLoading) {
    return (
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="border-b px-4 py-3 flex items-center gap-4">
          <Skeleton className="h-8 w-8 rounded" />
          <Skeleton className="h-8 w-48" />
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
          <Button data-testid="button-back-to-projects">Back to Projects</Button>
        </Link>
      </div>
    );
  }

  const chatInfo = chatTypeInfo[project.chatType];
  const TierIcon = chatTypeIcons[project.chatType];

  return (
    <div className="flex-1 flex overflow-hidden">
      {resourcesSidebarOpen && (
        <div className="w-72 border-r flex flex-col shrink-0 bg-background">
          <div className="p-3 border-b flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Settings className="h-4 w-4 text-muted-foreground" />
              <span className="text-sm font-medium">Instructions</span>
            </div>
            <Button variant="ghost" size="icon" data-testid="button-edit-instructions">
              <Pencil className="h-4 w-4" />
            </Button>
          </div>
          <div className="px-3 py-2 text-sm text-muted-foreground">
            Set up instructions for AI in this project
          </div>
          
          <div className="border-b">
            <div className="flex">
              <Button
                variant="ghost"
                className={`flex-1 rounded-none border-b-2 ${
                  resourcesTab === "conversations" 
                    ? "border-foreground" 
                    : "border-transparent text-muted-foreground"
                }`}
                onClick={() => setResourcesTab("conversations")}
                data-testid="tab-conversations"
              >
                Conversations
              </Button>
              <Button
                variant="ghost"
                className={`flex-1 rounded-none border-b-2 ${
                  resourcesTab === "sources" 
                    ? "border-foreground" 
                    : "border-transparent text-muted-foreground"
                }`}
                onClick={() => setResourcesTab("sources")}
                data-testid="tab-resources"
              >
                Resources
              </Button>
            </div>
          </div>
          
          <ScrollArea className="flex-1">
            {resourcesTab === "conversations" ? (
              <div className="p-2 space-y-1">
                {chatsLoading ? (
                  <div className="space-y-2 p-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : projectChats.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground text-sm">
                    <p>No conversations yet</p>
                  </div>
                ) : (
                  projectChats.map((chat) => (
                    <Button
                      key={chat.id}
                      variant={selectedChatId === chat.id ? "secondary" : "ghost"}
                      size="sm"
                      className="w-full justify-between"
                      onClick={() => setSelectedChatId(chat.id)}
                      data-testid={`chat-item-${chat.id}`}
                    >
                      <span className="truncate font-medium">{chat.title}</span>
                      <span className="text-xs text-muted-foreground shrink-0 ml-2">
                        {formatDate(chat.updatedAt)}
                      </span>
                    </Button>
                  ))
                )}
              </div>
            ) : (
              <div className="p-4 space-y-4">
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">AI Outputs</h4>
                  {allOutputs.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No outputs generated yet</p>
                  ) : (
                    <div className="space-y-1">
                      {allOutputs.slice(0, 5).map((output) => (
                        <Button 
                          key={output.id} 
                          variant="ghost" 
                          size="sm"
                          className="w-full justify-start gap-2"
                          data-testid={`output-item-${output.id}`}
                        >
                          {output.type === "image" && <Image className="h-4 w-4" />}
                          {output.type === "video" && <Video className="h-4 w-4" />}
                          {output.type === "cad" && <FileCode className="h-4 w-4" />}
                          <span className="text-sm truncate flex-1">{output.prompt?.slice(0, 30) || output.type}</span>
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
                
                <Separator />
                
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">CAD Files</h4>
                  {project.chatType === "concept" ? (
                    <p className="text-sm text-muted-foreground">Upgrade to Studio for CAD</p>
                  ) : (
                    <div className="space-y-1">
                      <Button 
                        variant="ghost" 
                        size="sm"
                        className="w-full justify-start gap-2"
                        data-testid="cad-file-dxf"
                      >
                        <FileText className="h-4 w-4" />
                        <span className="text-sm">stage-model.dxf</span>
                      </Button>
                      <Button 
                        variant="ghost" 
                        size="sm"
                        className="w-full justify-start gap-2"
                        data-testid="cad-file-obj"
                      >
                        <Box className="h-4 w-4" />
                        <span className="text-sm">stage-model.obj</span>
                      </Button>
                    </div>
                  )}
                </div>
                
                <Separator />
                
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Versions</h4>
                  {versions.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No versions saved</p>
                  ) : (
                    <div className="space-y-1">
                      {versions.map((version) => (
                        <Button 
                          key={version.id} 
                          variant="ghost" 
                          size="sm"
                          className="w-full justify-start gap-2"
                          data-testid={`version-item-${version.id}`}
                        >
                          <RefreshCw className="h-4 w-4" />
                          <span className="text-sm">v{version.version}</span>
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </ScrollArea>
        </div>
      )}
      
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="border-b px-4 py-2 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-2 rounded-full"
              onClick={() => setResourcesSidebarOpen(!resourcesSidebarOpen)}
              data-testid="button-project-title"
            >
              <Sparkles className="h-4 w-4" />
              <span className="font-medium truncate max-w-[200px]">{project.title}</span>
            </Button>
          </div>
          
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" data-testid="button-more-options">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-pin">
                  <Pin className="h-4 w-4" />
                  <span>Pin</span>
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="gap-3 cursor-pointer" data-testid="menu-move-to-project">
                    <FolderInput className="h-4 w-4" />
                    <span>Move to Project</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem className="cursor-pointer" data-testid="menu-move-project-1">Hamlet Stage Design</DropdownMenuItem>
                    <DropdownMenuItem className="cursor-pointer" data-testid="menu-move-project-2">Sci-Fi Film Set</DropdownMenuItem>
                    <DropdownMenuItem className="cursor-pointer" data-testid="menu-move-project-3">Modern Loft Interior</DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-unshare">
                  <UserMinus className="h-4 w-4" />
                  <span>Unshare Chat</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="gap-3 cursor-pointer text-destructive" data-testid="menu-delete">
                  <Trash2 className="h-4 w-4" />
                  <span>Delete Chat</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button size="sm" className="gap-2" data-testid="button-share">
              <Share className="h-4 w-4" />
              Share
            </Button>
            <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" data-testid="button-settings">
                  <Pencil className="h-4 w-4" />
                </Button>
              </SheetTrigger>
              <SheetContent className="w-80 sm:w-96">
                <SheetHeader>
                  <SheetTitle className="flex items-center gap-2">
                    <Settings2 className="h-5 w-5" />
                    Parameters
                  </SheetTitle>
                </SheetHeader>
                <ScrollArea className="h-[calc(100vh-100px)] pr-4">
                  <div className="space-y-6 py-4">
                    <div className="space-y-2">
                      <Label className="flex items-center gap-2">
                        <Cuboid className="h-4 w-4" />
                        Generation Mode
                      </Label>
                      <div className="grid grid-cols-2 gap-2">
                        {(Object.entries(generationModeIcons) as [GenerationMode, React.ComponentType<{ className?: string }>][]).map(([mode, Icon]) => (
                          <Button
                            key={mode}
                            variant={generationModes.includes(mode) ? "default" : "outline"}
                            className="justify-start gap-2 rounded-full"
                            onClick={() => toggleGenerationMode(mode)}
                            data-testid={`sidebar-mode-${mode}`}
                          >
                            <Icon className="h-4 w-4" />
                            <span className="capitalize">{mode === "3d" ? "3D" : mode === "cad" ? "CAD" : mode}</span>
                          </Button>
                        ))}
                      </div>
                    </div>
                    
                    <div className="space-y-2">
                      <Label>Category</Label>
                      <div className="grid grid-cols-2 gap-2">
                        {(Object.entries(categoryInfo) as [ProjectCategory, { name: string }][]).map(([key, info]) => {
                          const Icon = categoryIcons[key];
                          return (
                            <Button
                              key={key}
                              variant={project.category === key ? "default" : "outline"}
                              size="sm"
                              className="justify-start gap-2 rounded-full"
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
                            variant={project.designIntent.styles.includes(style) ? "default" : "outline"}
                            className="cursor-pointer capitalize text-xs rounded-full"
                            data-testid={`badge-style-${style}`}
                          >
                            {style}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  </div>
                </ScrollArea>
              </SheetContent>
            </Sheet>
          </div>
        </div>

        <div className="flex-1 flex flex-col overflow-hidden">
          {messages.length > 0 && selectedChatId ? (
            <ScrollArea className="flex-1 p-4">
              <div className="space-y-6 max-w-3xl mx-auto">
                {messagesLoading ? (
                  <div className="space-y-4">
                    <Skeleton className="h-20 w-full" />
                    <Skeleton className="h-32 w-full" />
                  </div>
                ) : (
                  messages.map((msg) => (
                    <ChatMessage key={msg.id} message={msg} layout="standard" />
                  ))
                )}
              </div>
            </ScrollArea>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6">
              <div className="max-w-2xl w-full text-center space-y-6">
                <div className="space-y-2">
                  <h1 className="text-3xl font-semibold tracking-tight">{project.title}</h1>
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
                          variant={project.category === key ? "default" : "outline"}
                          className="cursor-pointer gap-1.5 rounded-full"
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
          )}
          
          <div className="border-t bg-background p-4">
            <div className="max-w-3xl mx-auto">
              <div className="flex items-center gap-2">
                <div className="relative flex-1 flex items-center gap-2 rounded-full border bg-background px-2 py-2">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="shrink-0 rounded-full"
                        data-testid="button-attach"
                      >
                        <Paperclip className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-64 p-2">
                      <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-upload-file">
                        <FileUp className="h-4 w-4" />
                        <span>Upload a file</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-draw-sketch">
                        <PenTool className="h-4 w-4" />
                        <span>Draw a sketch</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-google-drive">
                        <HardDrive className="h-4 w-4" />
                        <span>Connect Google Drive</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-onedrive">
                        <Cloud className="h-4 w-4" />
                        <span>Connect Microsoft OneDrive</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger className="gap-3 cursor-pointer" data-testid="menu-recent">
                          <Clock className="h-4 w-4" />
                          <span>Recent</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                          <DropdownMenuItem className="cursor-pointer" data-testid="menu-recent-1">Recent Project 1</DropdownMenuItem>
                          <DropdownMenuItem className="cursor-pointer" data-testid="menu-recent-2">Recent Project 2</DropdownMenuItem>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger className="gap-3 cursor-pointer" data-testid="menu-projects">
                          <FolderKanban className="h-4 w-4" />
                          <span>Projects</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                          <DropdownMenuItem className="cursor-pointer" data-testid="menu-all-projects">All Projects</DropdownMenuItem>
                          <DropdownMenuItem className="cursor-pointer" data-testid="menu-shared">Shared with me</DropdownMenuItem>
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
                    className="resize-none border-0 focus-visible:ring-0 text-sm font-mono flex-1"
                    rows={1}
                    data-testid="textarea-message"
                  />
                  
                  <div className="flex items-center gap-1 shrink-0">
                    <Popover open={tierPopoverOpen} onOpenChange={setTierPopoverOpen}>
                      <PopoverTrigger asChild>
                        <Button 
                          variant="outline" 
                          size="sm"
                          className="rounded-full flex items-center justify-center gap-1.5"
                          data-testid="button-tier-selector"
                        >
                          <TierIcon className="h-4 w-4 shrink-0" />
                          <span className="capitalize hidden sm:inline text-xs font-medium">{project.chatType}</span>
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
                                <Button
                                  key={key}
                                  variant={project.chatType === key ? "secondary" : "ghost"}
                                  className="w-full justify-start gap-3"
                                  data-testid={`option-tier-${key}`}
                                >
                                  <Icon className="h-4 w-4 shrink-0" />
                                  <span className="font-medium">{info.name}</span>
                                  {project.chatType === key && (
                                    <Check className="h-4 w-4 text-primary ml-auto" />
                                  )}
                                </Button>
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
                      disabled={!message.trim() || sendMessageMutation.isPending}
                      onClick={handleSubmit}
                      className="rounded-full shrink-0"
                      data-testid="button-send"
                    >
                      {sendMessageMutation.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>
                
                <Sheet>
                  <SheetTrigger asChild>
                    <Button 
                      variant="outline" 
                      size="icon" 
                      className="rounded-full shrink-0"
                      data-testid="button-parameters"
                    >
                      <Settings2 className="h-4 w-4" />
                    </Button>
                  </SheetTrigger>
                  <SheetContent className="w-80 sm:w-96">
                    <SheetHeader>
                      <SheetTitle className="flex items-center gap-2">
                        <Settings2 className="h-5 w-5" />
                        Parameters
                      </SheetTitle>
                    </SheetHeader>
                    <ScrollArea className="h-[calc(100vh-100px)] pr-4">
                      <div className="space-y-6 py-4">
                        <div className="space-y-2">
                          <Label className="flex items-center gap-2">
                            <Cuboid className="h-4 w-4" />
                            Generation Mode
                          </Label>
                          <div className="grid grid-cols-2 gap-2">
                            {(Object.entries(generationModeIcons) as [GenerationMode, React.ComponentType<{ className?: string }>][]).map(([mode, Icon]) => (
                              <Button
                                key={mode}
                                variant={generationModes.includes(mode) ? "default" : "outline"}
                                className="justify-start gap-2 rounded-full"
                                onClick={() => toggleGenerationMode(mode)}
                                data-testid={`param-mode-${mode}`}
                              >
                                <Icon className="h-4 w-4" />
                                <span className="capitalize">{mode === "3d" ? "3D" : mode === "cad" ? "CAD" : mode}</span>
                              </Button>
                            ))}
                          </div>
                        </div>
                        
                        <div className="space-y-2">
                          <Label>Design Style</Label>
                          <div className="flex flex-wrap gap-1.5">
                            {styleOptions.map((style) => (
                              <Badge
                                key={style}
                                variant={project.designIntent.styles.includes(style) ? "default" : "outline"}
                                className="cursor-pointer capitalize text-xs rounded-full"
                                data-testid={`param-style-${style}`}
                              >
                                {style}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      </div>
                    </ScrollArea>
                  </SheetContent>
                </Sheet>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
