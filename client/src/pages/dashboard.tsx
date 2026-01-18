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
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo } from "@shared/schema";
import type { ProjectCategory, ChatType, Project } from "@shared/schema";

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
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  
  const [message, setMessage] = useState("");
  const [category, setCategory] = useState<ProjectCategory>("set-design");
  const [chatType, setChatType] = useState<ChatType>("concept");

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
          styles: [],
          mood: message,
          colorPalette: "",
          budgetLevel: "medium",
        },
        spatialConstraints: {},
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

  const TierIcon = chatTypeIcons[chatType];

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 flex flex-col items-center justify-center p-6">
        <div className="max-w-2xl w-full text-center space-y-6">
          <div className="space-y-2">
            <h1 className="text-3xl font-semibold tracking-tight">What can I help you design?</h1>
            <p className="text-muted-foreground">
              Describe your scenography vision and let AI bring it to life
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
            <div className="relative flex-1 flex items-center gap-2 rounded-[32px] border bg-background p-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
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
              placeholder="Describe your scenography vision..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={handleKeyDown}
              className="min-h-[44px] max-h-[200px] resize-none border-0 focus-visible:ring-0 p-2 py-[10px]"
              rows={1}
              data-testid="textarea-message"
            />
            
            <div className="flex items-center gap-1 shrink-0">
              <Popover open={tierPopoverOpen} onOpenChange={setTierPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button 
                    variant="outline" 
                    className="gap-2 pr-2 rounded-full"
                    data-testid="button-tier-selector"
                  >
                    <TierIcon className="h-4 w-4" />
                    <span className="capitalize">{chatType}</span>
                    <ChevronUp className={`h-3 w-3 transition-transform ${tierPopoverOpen ? "" : "rotate-180"}`} />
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
                className="rounded-full h-10 w-10 shrink-0"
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
          
            <Button
              variant="outline"
              size="icon"
              className="rounded-full h-10 w-10 shrink-0"
              data-testid="button-parameters"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </Button>
          </div>
          
          <p className="text-xs text-center text-muted-foreground">
            AI-powered scenography for set design, architecture, and film visualization
          </p>
        </div>
      </div>
    </div>
  );
}
