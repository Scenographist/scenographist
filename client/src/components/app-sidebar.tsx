import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import logoImage from "@assets/logo-light@2x_1768752514901.webp";
import {
  LayoutDashboard,
  FolderKanban,
  Plus,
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
import { Button } from "@/components/ui/button";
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

const mainNavItems = [
  {
    title: "Dashboard",
    url: "/dashboard",
    icon: LayoutDashboard,
  },
  {
    title: "Projects",
    url: "/projects",
    icon: FolderKanban,
  },
];

const mockUser = {
  id: "user-1",
  name: "Alex Designer",
  email: "alex@scenographist.com",
  avatar: "AD",
};

export function AppSidebar() {
  const [location] = useLocation();

  const { data: projects = [], isLoading } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  const recentProjects = projects.slice(0, 5);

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
          <SidebarGroupContent>
            <SidebarMenu>
              {mainNavItems.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton
                    asChild
                    isActive={location === item.url || (item.url === "/projects" && location.startsWith("/projects"))}
                  >
                    <Link href={item.url} data-testid={`link-nav-${item.title.toLowerCase()}`}>
                      <item.icon className="h-4 w-4" />
                      <span>{item.title}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarSeparator />

        <SidebarGroup>
          <SidebarGroupContent className="px-2">
            <Link href="/projects/new">
              <Button className="w-full gap-2" data-testid="button-new-project">
                <Plus className="h-4 w-4" />
                New Project
              </Button>
            </Link>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarSeparator />

        <Collapsible defaultOpen className="group/collapsible">
          <SidebarGroup>
            <SidebarGroupLabel asChild>
              <CollapsibleTrigger className="flex w-full items-center gap-2 px-2 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
                Recent Projects
                <ChevronDown className="ml-auto h-4 w-4 transition-transform group-data-[state=open]/collapsible:rotate-180" />
              </CollapsibleTrigger>
            </SidebarGroupLabel>
            <CollapsibleContent>
              <SidebarGroupContent>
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
                  ) : recentProjects.length === 0 ? (
                    <SidebarMenuItem>
                      <div className="px-2 py-4 text-center text-sm text-muted-foreground">
                        No projects yet
                      </div>
                    </SidebarMenuItem>
                  ) : (
                    recentProjects.map((project) => {
                      const Icon = categoryIcons[project.category];
                      return (
                        <SidebarMenuItem key={project.id}>
                          <SidebarMenuButton
                            asChild
                            isActive={location === `/projects/${project.id}`}
                            className="justify-between"
                          >
                            <Link href={`/projects/${project.id}`} data-testid={`link-project-${project.id}`}>
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                                <span className="truncate">{project.title}</span>
                              </div>
                              <Badge
                                variant={project.status === "active" ? "default" : "secondary"}
                                className="text-[10px] px-1.5 py-0 shrink-0"
                              >
                                {project.chatType}
                              </Badge>
                            </Link>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      );
                    })
                  )}
                </SidebarMenu>
              </SidebarGroupContent>
            </CollapsibleContent>
          </SidebarGroup>
        </Collapsible>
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
