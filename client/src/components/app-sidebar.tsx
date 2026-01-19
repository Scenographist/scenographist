import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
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
  AudioLines,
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
import type { Project, ProjectCategory } from "@shared/schema";

const categoryIcons: Record<ProjectCategory, React.ComponentType<{ className?: string }>> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};


const mockUser = {
  id: "user-1",
  name: "Alex Designer",
  email: "alex@scenographist.com",
  avatar: "AD",
};

export function AppSidebar() {
  const [location] = useLocation();
  const [visibleCount, setVisibleCount] = useState(5);

  const { data: projects = [], isLoading } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  const visibleProjects = projects.slice(0, visibleCount);
  const hasMoreProjects = projects.length > visibleCount;

  return (
    <Sidebar>
      <SidebarHeader className="p-4">
        <Link href="/dashboard">
          <div className="flex items-center gap-3 cursor-pointer" data-testid="link-logo">
            <img 
              src={logoImage} 
              alt="Scenographist" 
              className="w-8 h-8 object-contain"
            />
            <span className="font-semibold text-lg tracking-tight">Scenographist</span>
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
              />
            </div>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={location === "/projects/new"}>
                  <Link href="/projects/new" data-testid="link-new-project">
                    <PenLine className="h-4 w-4" />
                    <span>New Project</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={location === "/files"}>
                  <Link href="/files" data-testid="link-files">
                    <FolderOpen className="h-4 w-4" />
                    <span>Files</span>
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
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={location === "/voice"}>
                  <Link href="/voice" data-testid="link-voice">
                    <AudioLines className="h-4 w-4" />
                    <span>Voice</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <Collapsible defaultOpen className="group/collapsible">
          <SidebarGroup>
            <SidebarGroupLabel asChild>
              <CollapsibleTrigger className="flex w-full items-center gap-2 px-2 py-1.5 text-sm font-medium hover:text-foreground">
                <FolderKanban className="h-4 w-4" />
                Projects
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
                            className="ml-0 text-muted-foreground"
                            onClick={() => setVisibleCount(prev => prev + 5)}
                            data-testid="button-see-more-projects"
                          >
                            <span>See more</span>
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
          <SidebarGroupLabel>Recent Chats</SidebarGroupLabel>
          <SidebarGroupContent className="relative ml-4 border-l border-muted/30">
            <SidebarMenu>
              {isLoading ? (
                [1, 2, 3].map((i) => (
                  <SidebarMenuItem key={i}>
                    <div className="flex items-center gap-2 px-2 py-1.5">
                      <Skeleton className="h-4 w-4 rounded" />
                      <Skeleton className="h-4 flex-1" />
                    </div>
                  </SidebarMenuItem>
                ))
              ) : projects.length === 0 ? (
                <SidebarMenuItem>
                  <div className="px-2 py-4 text-center text-sm text-muted-foreground">
                    No recent chats
                  </div>
                </SidebarMenuItem>
              ) : (
                projects
                  .sort((a, b) => new Date(b.updatedAt || b.createdAt || "").getTime() - new Date(a.updatedAt || a.createdAt || "").getTime())
                  .slice(0, 5)
                  .map((project) => {
                    return (
                      <SidebarMenuItem key={`recent-${project.id}`}>
                        <SidebarMenuButton
                          asChild
                          isActive={location === `/projects/${project.id}`}
                        >
                          <Link href={`/projects/${project.id}`} data-testid={`link-recent-chat-${project.id}`}>
                            <div className="flex flex-col min-w-0 ml-2">
                              <span className="truncate text-sm font-medium">{project.title}</span>
                              {project.lastMessage && (
                                <span className="truncate text-[10px] text-muted-foreground">
                                  {project.lastMessage}
                                </span>
                              )}
                            </div>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })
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
                  {mockUser.avatar}
                </AvatarFallback>
              </Avatar>
              <div className="flex flex-col min-w-0 flex-1 text-left">
                <span className="text-sm font-medium truncate">{mockUser.name}</span>
                <span className="text-xs text-muted-foreground truncate">{mockUser.email}</span>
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
              <Link href="/files">
                <button className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left" data-testid="menu-files">
                  <FolderOpen className="h-4 w-4" />
                  Files
                </button>
              </Link>
              <Link href="/knowledge-base">
                <button className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left" data-testid="menu-knowledge">
                  <Sparkles className="h-4 w-4" />
                  Knowledge Base
                </button>
              </Link>
              <Link href="/help">
                <button className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left" data-testid="menu-help">
                  <HelpCircle className="h-4 w-4" />
                  Help
                </button>
              </Link>
              
              <Separator className="my-1" />
              
              <button className="flex items-center gap-3 w-full px-3 py-2 text-sm rounded-md hover-elevate text-left text-destructive" data-testid="menu-signout">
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
