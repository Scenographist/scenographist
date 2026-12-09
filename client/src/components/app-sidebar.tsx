import { Activity, Box, ListTree } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import logoImage from "@assets/logo-light@2x_1768752514901.webp";
import {
  Settings,
  HelpCircle,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Theater,
  Film,
  Home,
  Building2,
  FolderOpen,
  ListTodo,
  Sparkles,
  LogOut,
  Search,
  History,
  FolderKanban,
  LayoutGrid,
  PenLine,
  PenTool,
  AudioLines,
  MoreVertical,
  Pencil,
  Pin,
  Trash2,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarHeader,
  SidebarFooter,
  SidebarSeparator,
} from "@/components/ui/sidebar";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Project, ProjectCategory } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { isSuperAdmin } from "@/components/admin/api";

const categoryIcons: Record<ProjectCategory, React.ComponentType<{ className?: string }>> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};


/** Initials for the avatar, falling back to the email, then to a neutral mark. */
function initialsFor(user: { firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  const initials = `${user.firstName?.[0] ?? ""}${user.lastName?.[0] ?? ""}`.trim();
  if (initials) return initials.toUpperCase();
  return user.email?.[0]?.toUpperCase() ?? "?";
}

function displayNameFor(user: { firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return name || user.email || "Your account";
}

export function AppSidebar() {
  const [location] = useLocation();
  const [visibleCount, setVisibleCount] = useState(5);
  const [searchQuery, setSearchQuery] = useState("");
  // Previously a hardcoded `mockUser` ("Alex Designer") was rendered here
  // unconditionally, so every signed-in user saw someone else's name and email
  // in their own sidebar.
  const { user } = useAuth();

  const { data: projects = [], isLoading } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  const deleteProjectMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/projects/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
    },
  });

  const renameMutation = useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) => {
      const response = await apiRequest("PATCH", `/api/projects/${id}`, { title });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
    },
  });

  const filteredProjects = projects.filter(project => 
    project.title.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const visibleProjects = filteredProjects.slice(0, visibleCount);
  const hasMoreProjects = filteredProjects.length > visibleCount;

  // Group projects for "History" section
  const groupedProjects = filteredProjects.reduce((acc, project) => {
    const date = new Date(project.updatedAt || project.createdAt || "");
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);

    let group = "January"; // Default based on screenshot
    if (date.toDateString() === now.toDateString()) {
      group = "Today";
    } else if (date.toDateString() === yesterday.toDateString()) {
      group = "Yesterday";
    } else if (date.getMonth() === 0) {
      group = "January";
    } else {
      group = date.toLocaleString('default', { month: 'long' });
    }

    if (!acc[group]) acc[group] = [];
    acc[group].push(project);
    return acc;
  }, {} as Record<string, Project[]>);

  // Define group order
  const groupOrder = ["Today", "Yesterday", "January"]; // Simplified based on screenshots

  return (
    <Sidebar role="navigation" aria-label="Workspace">
      <SidebarHeader className="p-4">
        <Link href="/dashboard">
          <div className="flex items-center gap-3 cursor-pointer" data-testid="link-logo">
            <img 
              src={logoImage} 
              alt="Scenographist" 
              className="w-8 h-8 object-contain"
            />
          </div>
        </Link>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent className="px-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search"
                className="pl-9 bg-muted/50 border-0 rounded-full"
                data-testid="input-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                  <SidebarMenuButton asChild isActive={location.startsWith("/studio")}>
                    <Link href="/studio"><Box className="h-4 w-4"/><span>Studio</span><kbd className="ml-auto text-xs">S</kbd></Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={location === "/projects/new"}>
                  <Link href="/projects/new" data-testid="link-new-scene">
                    <PenLine className="h-4 w-4" />
                    <span>New scene</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={location.startsWith("/queue")}>
                  <Link href="/queue" data-testid="link-render-queue">
                    <ListTree className="h-4 w-4" />
                    <span>Render queue</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={location === "/draw"}>
                  <Link href="/draw" data-testid="link-draw">
                    <PenTool className="h-4 w-4" />
                    <span>Draw</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={location === "/voice"}>
                  <Link href="/voice" data-testid="link-voice">
                    <AudioLines className="h-4 w-4" />
                    <span>Voice</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={location === "/apps"}>
                  <Link href="/apps" data-testid="link-apps">
                    <LayoutGrid className="h-4 w-4" />
                    <span>Apps</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {/* Shown only to operators; the server decides access to /api/admin/*. */}
              {isSuperAdmin(user) && (
                <SidebarMenuItem>
                  <SidebarMenuButton asChild isActive={location.startsWith("/admin")}>
                    <Link href="/admin" data-testid="link-operations">
                      <Activity className="h-4 w-4" />
                      <span>Operations</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <Collapsible defaultOpen className="group/collapsible">
          <SidebarGroup>
            <SidebarGroupLabel asChild>
              <CollapsibleTrigger className="flex w-full items-center gap-2 px-2 py-1.5 text-sm font-medium hover:text-foreground">
                <FolderKanban className="h-4 w-4" />
                Scenes by project
                <ChevronDown className="ml-auto h-4 w-4 transition-transform group-data-[state=open]/collapsible:rotate-180" />
              </CollapsibleTrigger>
            </SidebarGroupLabel>
            <CollapsibleContent>
              <SidebarGroupContent className="relative ml-4 border-l border-muted/30">
                <SidebarMenu>
                  {isLoading ? (
                    [1, 2, 3].map((i) => (
                      <SidebarMenuItem key={i}>
                        <div className="flex items-center gap-2 px-2 py-1.5 ml-4">
                          <Skeleton className="h-4 w-4 rounded" />
                          <Skeleton className="h-4 flex-1" />
                        </div>
                      </SidebarMenuItem>
                    ))
                  ) : visibleProjects.length === 0 ? (
                    <SidebarMenuItem>
                      <div className="px-2 py-4 text-center text-sm text-muted-foreground">
                        No projects yet
                      </div>
                    </SidebarMenuItem>
                  ) : (
                    <>
                      {visibleProjects.map((project) => {
                        const Icon = categoryIcons[project.category];
                        return (
                          <SidebarMenuItem key={project.id}>
                            <SidebarMenuButton
                              asChild
                              isActive={location === `/projects/${project.id}`}
                              className="ml-0"
                            >
                              <Link href={`/projects/${project.id}`} data-testid={`link-project-${project.id}`}>
                                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                                <span className="truncate ml-[-4px]">{project.title}</span>
                              </Link>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        );
                      })}
                      {hasMoreProjects && (
                        <SidebarMenuItem>
                          <SidebarMenuButton 
                            className="ml-0 text-muted-foreground hover:text-foreground h-8"
                            onClick={() => setVisibleCount(prev => prev + 5)}
                            data-testid="button-see-all-projects"
                          >
                            <span className="text-xs font-medium">See all</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      )}
                    </>
                  )}
                </SidebarMenu>
              </SidebarGroupContent>
            </CollapsibleContent>
          </SidebarGroup>
        </Collapsible>

        <SidebarGroup>
          <SidebarGroupLabel className="flex items-center gap-2">
            <History className="h-4 w-4" />
            History
          </SidebarGroupLabel>
          <SidebarGroupContent className="relative ml-4 border-l border-muted/30">
            <SidebarMenu>
              {isLoading ? (
                [1, 2, 3].map((i) => (
                  <SidebarMenuItem key={i}>
                    <div className="flex items-center gap-2 px-2 py-1.5 ml-4">
                      <Skeleton className="h-4 w-4 rounded" />
                      <Skeleton className="h-4 flex-1" />
                    </div>
                  </SidebarMenuItem>
                ))
              ) : projects.length === 0 ? (
                <SidebarMenuItem>
                  <div className="px-2 py-4 text-center text-sm text-muted-foreground ml-4">
                    No history yet
                  </div>
                </SidebarMenuItem>
              ) : (
                <>
                  {groupOrder.map((groupName) => {
                    const groupItems = groupedProjects[groupName];
                    if (!groupItems?.length) return null;

                    return (
                      <li key={groupName} className="space-y-1 mt-2">
                        <div className="px-4 py-1.5 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                          {groupName}
                        </div>
                        <SidebarMenu>
                        {groupItems.slice(0, groupName === "January" ? 8 : 5).map((project) => (
                          <SidebarMenuItem key={`history-${project.id}`}>
                            <div className="group/item flex items-center pr-2">
                              <SidebarMenuButton
                                asChild
                                isActive={location === `/projects/${project.id}`}
                                className="flex-1 ml-0"
                              >
                                <Link href={`/projects/${project.id}`} data-testid={`link-history-${project.id}`}>
                                  <span className="truncate ml-2">{project.title}</span>
                                </Link>
                              </SidebarMenuButton>

                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <button 
                                    className="inline-flex h-6 w-6 items-center justify-center p-1 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 focus-visible:ring-1 focus-visible:ring-ring transition-opacity hover:bg-muted rounded"
                                    aria-label={`${project.title} actions`}
                                    data-testid={`button-history-menu-${project.id}`}
                                  >
                                    <MoreVertical className="h-3.5 w-3.5 text-muted-foreground" />
                                  </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-40">
                                  <DropdownMenuItem 
                                    className="gap-2 cursor-pointer"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const newTitle = window.prompt("Enter new project title:", project.title);
                                      if (newTitle && newTitle !== project.title) {
                                        renameMutation.mutate({ id: project.id, title: newTitle });
                                      }
                                    }}
                                  >
                                    <Pencil className="h-4 w-4" />
                                    <span>Rename</span>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem className="gap-2 cursor-pointer">
                                    <Pin className="h-4 w-4" />
                                    <span>Pin</span>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem 
                                    className="gap-2 text-destructive cursor-pointer"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      if (window.confirm("Are you sure you want to delete this project?")) {
                                        deleteProjectMutation.mutate(project.id);
                                      }
                                    }}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                    <span>Delete</span>
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </SidebarMenuItem>
                        ))}
                        </SidebarMenu>
                      </li>
                    );
                  })}
                  {hasMoreProjects && (
                    <SidebarMenuItem>
                      <SidebarMenuButton 
                        className="ml-0 text-muted-foreground hover:text-foreground h-8" 
                        data-testid="button-see-all-history"
                        onClick={() => setVisibleCount(prev => prev + 5)}
                      >
                        <span className="text-xs font-medium ml-2">See all</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )}
                </>
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="p-2">
        <SidebarSeparator className="mb-2" />
        <Popover>
          <PopoverTrigger asChild>
            <button
              className="flex items-center gap-3 w-full px-2 py-2 rounded-md hover-elevate cursor-pointer"
              data-testid="button-user-menu"
            >
              <Avatar className="h-8 w-8">
                <AvatarFallback className="bg-primary text-primary-foreground text-xs">
                  {user ? initialsFor(user) : "?"}
                </AvatarFallback>
              </Avatar>
              <div className="flex flex-col min-w-0 flex-1 text-left">
                <span className="text-sm font-medium truncate">{user ? displayNameFor(user) : "Loading…"}</span>
                {user?.email && (
                  <span className="text-xs text-muted-foreground truncate">{user.email}</span>
                )}
              </div>
              <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" />
            </button>
          </PopoverTrigger>
          <PopoverContent 
            side="top" 
            align="start" 
            className="w-56 p-1"
            data-testid="popover-user-menu"
          >
            <div className="space-y-1">
              <Link href="/settings">
                <button className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left" data-testid="menu-settings">
                  <Settings className="h-4 w-4" />
                  Settings
                </button>
              </Link>
              <Link href="/tasks">
                <button className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left" data-testid="menu-tasks">
                  <ListTodo className="h-4 w-4" />
                  Tasks
                </button>
              </Link>
              <a href="https://docs.scenographist.com" target="_blank" rel="noopener noreferrer">
                <button className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left" data-testid="menu-knowledge">
                  <Sparkles className="h-4 w-4" />
                  Knowledge Base
                </button>
              </a>
              <Link href="/help">
                <button className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left" data-testid="menu-help">
                  <HelpCircle className="h-4 w-4" />
                  Help
                </button>
              </Link>
              
              <Separator className="my-1" />
              
              <button 
                onClick={async () => {
                  await fetch("/api/logout", { method: "POST", credentials: "include" });
                  window.location.href = "/";
                }}
                className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left text-destructive" 
                data-testid="menu-signout"
              >
                <LogOut className="h-4 w-4" />
                Sign Out
              </button>
            </div>
          </PopoverContent>
        </Popover>
      </SidebarFooter>
    </Sidebar>
  );
}
