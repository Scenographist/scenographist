import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  FolderKanban,
  Image,
  Sparkles,
  Plus,
  ArrowRight,
  Clapperboard,
  Theater,
  Film,
  Home,
  Building2,
  Loader2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { categoryInfo, chatTypeInfo } from "@shared/schema";
import type { Project, ProjectCategory, ChatType } from "@shared/schema";

const categoryIcons: Record<ProjectCategory, React.ComponentType<{ className?: string }>> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};

const statusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  active: "bg-primary/10 text-primary",
  completed: "bg-accent/10 text-accent",
};

export default function Dashboard() {
  const { data: projects = [], isLoading } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  const activeProjects = projects.filter((p) => p.status === "active");
  const totalRenders = 47;
  const recentProjects = projects.slice(0, 4);

  const stats = [
    {
      title: "Total Projects",
      value: projects.length,
      icon: FolderKanban,
      change: "+2 this week",
    },
    {
      title: "Active Concepts",
      value: activeProjects.length,
      icon: Sparkles,
      change: "3 in progress",
    },
    {
      title: "Renders Generated",
      value: totalRenders,
      icon: Image,
      change: "+12 today",
    },
  ];

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  if (isLoading) {
    return (
      <div className="flex-1 overflow-auto">
        <div className="p-6 max-w-7xl mx-auto space-y-8">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-4 w-96" />
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <Card key={i}>
                <CardHeader className="pb-2">
                  <Skeleton className="h-4 w-24" />
                </CardHeader>
                <CardContent>
                  <Skeleton className="h-8 w-16 mb-1" />
                  <Skeleton className="h-3 w-20" />
                </CardContent>
              </Card>
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {[1, 2, 3, 4].map((i) => (
              <Card key={i}>
                <CardContent className="pt-6">
                  <Skeleton className="h-20 w-full" />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto">
      <div className="p-6 max-w-7xl mx-auto space-y-8">
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="text-muted-foreground">
            Welcome back. Here's an overview of your scenography projects.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {stats.map((stat) => (
            <Card key={stat.title}>
              <CardHeader className="flex flex-row items-center justify-between gap-4 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {stat.title}
                </CardTitle>
                <stat.icon className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-bold">{stat.value}</div>
                <p className="text-xs text-muted-foreground mt-1">{stat.change}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Quick Actions</h2>
            <p className="text-sm text-muted-foreground">Start a new project or continue working</p>
          </div>
          <Link href="/projects/new">
            <Button className="gap-2" data-testid="button-create-project">
              <Plus className="h-4 w-4" />
              Create New Project
            </Button>
          </Link>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {Object.entries(chatTypeInfo).map(([key, info]) => (
            <Card key={key} className="hover-elevate cursor-pointer">
              <Link href={`/projects/new?type=${key}`}>
                <CardContent className="pt-6">
                  <div className="flex items-center gap-3 mb-3">
                    <Badge variant={key === "production" ? "default" : "secondary"}>
                      {info.name}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground mb-4">{info.description}</p>
                  <ul className="space-y-1">
                    {info.features.slice(0, 3).map((feature, idx) => (
                      <li key={idx} className="text-xs text-muted-foreground flex items-center gap-2">
                        <span className="w-1 h-1 rounded-full bg-primary" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Link>
            </Card>
          ))}
        </div>

        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">Recent Projects</h2>
            <Link href="/projects">
              <Button variant="ghost" size="sm" className="gap-1" data-testid="link-view-all-projects">
                View all
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
          </div>

          {recentProjects.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center">
                <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mx-auto mb-4">
                  <FolderKanban className="h-6 w-6 text-muted-foreground" />
                </div>
                <h3 className="font-medium mb-2">No projects yet</h3>
                <p className="text-sm text-muted-foreground mb-4">
                  Create your first scenography project to get started
                </p>
                <Link href="/projects/new">
                  <Button>Create Project</Button>
                </Link>
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {recentProjects.map((project) => {
                const Icon = categoryIcons[project.category];
                return (
                  <Link key={project.id} href={`/projects/${project.id}`}>
                    <Card className="hover-elevate cursor-pointer h-full" data-testid={`card-project-${project.id}`}>
                      <CardContent className="pt-6">
                        <div className="flex items-start justify-between gap-4 mb-3">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center">
                              <Icon className="h-5 w-5 text-muted-foreground" />
                            </div>
                            <div>
                              <h3 className="font-medium">{project.title}</h3>
                              <p className="text-sm text-muted-foreground">
                                {categoryInfo[project.category].name}
                              </p>
                            </div>
                          </div>
                          <Badge className={statusColors[project.status]}>
                            {project.status}
                          </Badge>
                        </div>
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Badge variant="outline" className="text-xs">
                              {chatTypeInfo[project.chatType].name}
                            </Badge>
                          </span>
                          <span>Updated {formatDate(project.updatedAt)}</span>
                        </div>
                      </CardContent>
                    </Card>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
