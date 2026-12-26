import { useCallback, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  Plus,
  Search,
  Grid3X3,
  List,
  Filter,
  Clapperboard,
  Theater,
  Film,
  Home,
  Building2,
  Loader2,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { categoryInfo, chatTypeInfo } from "@shared/schema";
import type { ProjectListItem, ProjectCategory, ProjectStatus, ChatType } from "@shared/schema";
import { CreationNotice } from "@/components/new-scene/creation-notice";
import { openNewScene } from "@/components/new-scene/new-scene-sheet";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { ItemMenu } from "@/components/lists/item-menu";

const categoryIcons: Record<ProjectCategory, React.ComponentType<{ className?: string }>> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};

const statusColors: Record<ProjectStatus, string> = {
  draft: "bg-muted text-muted-foreground",
  active: "bg-primary/10 text-primary",
  completed: "bg-muted text-foreground",
};

const openNewProject = () => openNewScene({ newProject: { title: "New project", category: "stage-design" } });

const count = (n: number, what: string) => `${n} ${n === 1 ? what : `${what}s`}`;
/** What the project holds (#353): its scenes and the one saved last. */
function Scenes({ project }: { project: ProjectListItem }) {
  const last = project.lastScene;
  return (
    <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]" data-testid={`project-scenes-${project.id}`}>
      {project.sceneCount ? count(project.sceneCount, "scene") : "No scenes yet"}
      {last && ` · last: ${last.title}, ${formatLength(last.footprint.width)} × ${formatLength(last.footprint.depth)}`}
    </p>
  );
}

export default function Projects() {
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  useShortcut({
    id: "projects-new-project",
    label: "Projects: new project with its first scene (free)",
    key: "",
    run: openNewProject,
    enabled: useCallback(() => !document.querySelector('[role="dialog"]'), []),
  });
  useShortcut({
    id: "projects-new-scene",
    label: "Projects: new scene (free)",
    key: "n",
    run: useCallback(() => openNewScene(), []),
    enabled: useCallback(() => !document.querySelector('[role="dialog"]'), []),
  });
  const { data: projects = [], isLoading, isError, refetch } = useQuery<ProjectListItem[]>({
    queryKey: ["/api/projects"],
    // Scene work changes the order and the Updated dates.
    staleTime: 0,
  });

  const filteredProjects = projects.filter((project) => {
    const matchesSearch = project.title.toLowerCase().includes(search.toLowerCase());
    const matchesCategory = categoryFilter === "all" || project.category === categoryFilter;
    const matchesStatus = statusFilter === "all" || project.status === statusFilter;
    return matchesSearch && matchesCategory && matchesStatus;
  });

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
        <div className="p-6 max-w-7xl mx-auto space-y-6">
          <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
            <div>
              <Skeleton className="h-8 w-32 mb-2" />
              <Skeleton className="h-4 w-64" />
            </div>
            <Skeleton className="h-10 w-32" />
          </div>
          <div className="flex gap-4">
            <Skeleton className="h-10 flex-1" />
            <Skeleton className="h-10 w-44" />
            <Skeleton className="h-10 w-36" />
          </div>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <Card key={i}>
                <CardContent className="pt-6">
                  <Skeleton className="h-24 w-full" />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (isError) return (
    <section role="alert" className="p-6 space-y-3">
      <h1 className="font-serif text-2xl">Projects unavailable</h1>
      <p className="text-muted-foreground">The project list could not be loaded.</p>
      <Button variant="outline" onClick={() => void refetch()}>Retry loading projects</Button>
    </section>
  );

  return (
    <div className="flex-1 overflow-auto">
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
          <div>
            <h1 className="text-2xl font-serif font-normal">Projects</h1>
            <p className="text-muted-foreground" data-testid="projects-total">
              {projects.length ? `${count(projects.length, "project")} · ${count(projects.reduce((n, p) => n + p.sceneCount, 0), "scene")}` : "Each project holds its scenes, files and conversations"}
            </p>
          </div>
          {/* #353: the same free creation sheet as Scenes and Studio, opened
              over Projects (N). A first scene starts its project. */}
          <div className="flex flex-wrap gap-2">
            {/* With projects already there, the sheet selects the latest one.
                This entry names a new project instead (#353). */}
            {projects.length > 0 && (
              <Button variant="outline" className="h-11 sm:h-9" onClick={openNewProject}>New project · free</Button>
            )}
            <Button className="gap-2 h-11 sm:h-9" data-testid="button-new-project" onClick={() => openNewScene()}>
              <Plus className="h-4 w-4" />
              New scene
              <kbd className="ml-1 text-xs opacity-70" aria-hidden>N</kbd>
            </Button>
          </div>
        </div>
        <CreationNotice />

        <div className="flex flex-col sm:flex-row gap-4">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              aria-label="Search projects"
              placeholder="Search projects..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-10"
              data-testid="input-search-projects"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Select value={categoryFilter} onValueChange={setCategoryFilter}>
              <SelectTrigger aria-label="Filter by category" className="w-[180px] max-w-full" data-testid="select-category-filter">
                <Filter className="h-4 w-4 mr-2" />
                <SelectValue placeholder="Category" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {Object.entries(categoryInfo).map(([key, info]) => (
                  <SelectItem key={key} value={key}>
                    {info.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger aria-label="Filter by status" className="w-[140px] max-w-full" data-testid="select-status-filter">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
              </SelectContent>
            </Select>
            <div role="group" aria-label="Project layout" className="flex border rounded-md">
              <Button
                variant={viewMode === "grid" ? "secondary" : "ghost"}
                size="icon"
                aria-label="Grid view"
                aria-pressed={viewMode === "grid"}
                onClick={() => setViewMode("grid")}
                data-testid="button-view-grid"
              >
                <Grid3X3 className="h-4 w-4" />
              </Button>
              <Button
                variant={viewMode === "list" ? "secondary" : "ghost"}
                size="icon"
                aria-label="List view"
                aria-pressed={viewMode === "list"}
                onClick={() => setViewMode("list")}
                data-testid="button-view-list"
              >
                <List className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        {filteredProjects.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
              <Search className="h-8 w-8 text-muted-foreground" />
            </div>
            <h3 className="text-lg font-medium mb-2">{projects.length === 0 ? "No projects yet" : "No projects found"}</h3>
            <p className="text-muted-foreground mb-4">
              {projects.length === 0
                ? "A first scene starts its project. Start blank or try a sample, both free."
                : "Try adjusting your search or filters"}
            </p>
            <Button className="h-11 sm:h-9" onClick={() => openNewScene()}>New scene · free</Button>
          </div>
        ) : viewMode === "grid" ? (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {filteredProjects.map((project) => {
              const Icon = categoryIcons[project.category];
              return (
                <div key={project.id} className="relative">
                <Link href={`/projects/${project.id}`}>
                  <Card
                    className="hover-elevate cursor-pointer h-full"
                    data-testid={`card-project-${project.id}`}
                  >
                    <CardContent className="pt-6">
                      <div className="flex items-start justify-between gap-4 mb-4 pr-6">
                        <div className="w-12 h-12 rounded-md bg-muted flex items-center justify-center">
                          <Icon className="h-6 w-6 text-muted-foreground" />
                        </div>
                        <Badge className={statusColors[project.status]}>
                          {project.status}
                        </Badge>
                      </div>
                      <h3 className="font-semibold mb-1 [overflow-wrap:anywhere]">{project.title}</h3>
                      <Scenes project={project} />
                      <p className="text-sm text-muted-foreground mb-4">
                        {categoryInfo[project.category].name}
                      </p>
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <Badge variant="outline">
                          {chatTypeInfo[project.chatType].name}
                        </Badge>
                        <span>Updated {formatDate(project.updatedAt)}</span>
                      </div>
                    </CardContent>
                  </Card>
                </Link>
                <div className="absolute right-1 top-1"><ItemMenu item={{ kind: "project", id: project.id, title: project.title, scenes: project.sceneCount }} /></div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-2">
            {filteredProjects.map((project) => {
              const Icon = categoryIcons[project.category];
              return (
                <div key={project.id} className="relative">
                <Link href={`/projects/${project.id}`}>
                  <Card
                    className="hover-elevate cursor-pointer"
                    data-testid={`card-project-${project.id}`}
                  >
                    <CardContent className="py-4 pr-14 flex flex-wrap items-center gap-4">
                      <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center shrink-0">
                        <Icon className="h-5 w-5 text-muted-foreground" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <h3 className="font-medium truncate">{project.title}</h3>
                        <Scenes project={project} />
                        <p className="text-sm text-muted-foreground">
                          {categoryInfo[project.category].name}
                        </p>
                      </div>
                      <Badge variant="outline" className="shrink-0">
                        {chatTypeInfo[project.chatType].name}
                      </Badge>
                      <Badge className={`shrink-0 ${statusColors[project.status]}`}>
                        {project.status}
                      </Badge>
                      <span className="text-sm text-muted-foreground shrink-0">
                        {formatDate(project.updatedAt)}
                      </span>
                    </CardContent>
                  </Card>
                </Link>
                <div className="absolute right-1 top-1"><ItemMenu item={{ kind: "project", id: project.id, title: project.title, scenes: project.sceneCount }} /></div>
                </div>
              );
            })}
          </div>
        )}
        <p className="text-sm">
          <Link href="/recently-deleted" className="inline-flex min-h-11 items-center underline underline-offset-4 sm:min-h-0">Recently deleted</Link>
        </p>
      </div>
    </div>
  );
}
