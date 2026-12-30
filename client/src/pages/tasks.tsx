import { useRef, useState } from "react";
import { Link, useSearch } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Plus,
  LayoutGrid,
  List,
  Search,
  Calendar,
  AlertCircle,
  CheckCircle2,
  Circle,
  Timer,
  Eye,
  MoreHorizontal,
  Target,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { TaskMoveMenu } from "@/components/tasks/task-move-menu";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { Task, Sprint, TaskStatus, TaskPriority, Project } from "@shared/schema";
import { readLastProject } from "@/lib/last-project";
import { taskStatusInfo, taskPriorityInfo } from "@shared/schema";
import { SprintBoardStatus, sprintBoardState } from "@/components/tasks/sprint-board-status";

const statusColumns: TaskStatus[] = ["backlog", "todo", "in-progress", "review", "done"];

const NO_PROJECT = "none";

/** Projects are cached by React Query, so every card shares one request. */
function useProjectTitle(projectId?: string): string | undefined {
  const { data } = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  return projectId ? data?.find(p => p.id === projectId)?.title : undefined;
}

const priorityIcons: Record<TaskPriority, React.ReactNode> = {
  low: <Circle className="h-3 w-3 text-muted-foreground" />,
  medium: <Timer className="h-3 w-3 text-yellow-500" />,
  high: <AlertCircle className="h-3 w-3 text-orange-500" />,
  urgent: <AlertCircle className="h-3 w-3 text-destructive" />,
};

const statusIcons: Record<TaskStatus, React.ReactNode> = {
  backlog: <Circle className="h-4 w-4 text-muted-foreground" />,
  todo: <Circle className="h-4 w-4 text-blue-500" />,
  "in-progress": <Timer className="h-4 w-4 text-yellow-500" />,
  review: <Eye className="h-4 w-4 text-purple-500" />,
  done: <CheckCircle2 className="h-4 w-4 text-green-500" />,
};

function TaskCard({ task, onStatusChange }: { task: Task; onStatusChange: (id: string, status: TaskStatus) => void }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: task.id });

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    position: 'relative' as const,
    zIndex: isDragging ? 50 : 1,
  };

  const formatDate = (dateStr?: string) => {
    if (!dateStr) return null;
    const date = new Date(dateStr);
    const now = new Date();
    const diff = date.getTime() - now.getTime();
    const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
    
    if (days < 0) return { text: "Overdue", color: "text-destructive" };
    if (days === 0) return { text: "Today", color: "text-orange-500" };
    if (days === 1) return { text: "Tomorrow", color: "text-yellow-500" };
    return { text: date.toLocaleDateString("en-US", { month: "short", day: "numeric" }), color: "text-muted-foreground" };
  };

  const dueInfo = formatDate(task.dueDate);
  const projectTitle = useProjectTitle(task.projectId);

  return (
    <Card 
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className="hover-elevate cursor-pointer rounded-xl border-none bg-muted/50 mb-2" 
      data-testid={`card-task-${task.id}`}
    >
      <CardContent className="p-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {priorityIcons[task.priority]}
            <span className="font-medium text-sm truncate">{task.title}</span>
          </div>
          <TaskMoveMenu taskId={task.id} taskTitle={task.title} status={task.status} onMove={onStatusChange} />
        </div>
        
        {task.description && (
          <p className="text-xs text-muted-foreground line-clamp-2">{task.description}</p>
        )}

        {projectTitle && (
          <p className="text-xs text-muted-foreground truncate" data-testid={`task-project-${task.id}`}>
            <span className="sr-only">Project: </span>{projectTitle}
          </p>
        )}
        
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            {task.storyPoints && (
              <Badge variant="secondary" className="rounded-full text-[10px] py-0 px-2 h-5">
                {task.storyPoints} SP
              </Badge>
            )}
            {task.tags.slice(0, 2).map((tag) => (
              <Badge key={tag} variant="outline" className="rounded-full text-[10px] py-0 px-2 h-5">
                {tag}
              </Badge>
            ))}
          </div>
          <div className="flex items-center gap-2 text-xs shrink-0">
            {dueInfo && (
              <span className={`flex items-center gap-1 ${dueInfo.color}`}>
                <Calendar className="h-3 w-3" />
                {dueInfo.text}
              </span>
            )}
            {task.assignee && (
              <div className="w-5 h-5 rounded-full bg-primary/20 flex items-center justify-center text-[10px] font-medium">
                {task.assignee.split(" ").map(n => n[0]).join("")}
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function KanbanColumn({ status, tasks, onStatusChange }: { status: TaskStatus; tasks: Task[]; onStatusChange: (id: string, status: TaskStatus) => void }) {
  const columnTasks = tasks.filter((t) => t.status === status);
  const totalPoints = columnTasks.reduce((sum, t) => sum + (t.storyPoints || 0), 0);

  return (
    <div className="flex-1 min-w-full sm:min-w-[280px] sm:max-w-[320px] flex flex-col">
      <div className="flex items-center justify-between gap-2 px-2 py-3 border-b bg-background/50 sticky top-0 z-10">
        <div className="flex items-center gap-2">
          {statusIcons[status]}
          <span className="font-medium text-sm">{taskStatusInfo[status].name}</span>
          <Badge variant="secondary" className="rounded-full text-xs ml-1">
            {columnTasks.length}
          </Badge>
        </div>
        {totalPoints > 0 && (
          <span className="text-xs text-muted-foreground">{totalPoints} pts</span>
        )}
      </div>
      <ScrollArea className="flex-1 p-2">
        <SortableContext 
          items={columnTasks.map(t => t.id)} 
          strategy={verticalListSortingStrategy}
        >
          {columnTasks.length === 0 ? (
            <div className="text-center py-8 text-sm text-muted-foreground">
              No tasks
            </div>
          ) : (
            columnTasks.map((task) => (
              <TaskCard key={task.id} task={task} onStatusChange={onStatusChange} />
            ))
          )}
        </SortableContext>
      </ScrollArea>
    </div>
  );
}

function SprintView({ tasks, activeSprint, searching }: { tasks: Task[]; activeSprint: Sprint; searching: boolean }) {
  const sprintTasks = tasks.filter((task) => task.sprintId === activeSprint.id);
  const backlog = tasks.filter((task) => !task.sprintId);
  const sprintBacklog = useRef<HTMLHeadingElement>(null);
  const { toast } = useToast();
  const addTask = useMutation({
    mutationFn: async ({ id }: { id: string; trigger: HTMLButtonElement }) => {
      const response = await apiRequest("PUT", `/api/tasks/${encodeURIComponent(id)}/active-sprint`, { sprintId: activeSprint.id });
      return response.json() as Promise<Task>;
    },
    onSuccess: (saved, { trigger }) => {
      // Move focus before the successful assignment removes the original button.
      if (document.activeElement === trigger) sprintBacklog.current?.focus();
      queryClient.setQueryData<Task[]>(["/api/tasks"], (previous) => previous?.map((task) => task.id === saved.id ? saved : task));
      toast({ title: "Task added to sprint", description: saved.title });
    },
    onError: () => {
      toast({ title: "Couldn't add task to sprint", description: "The board is being refreshed. Review the task and sprint before trying again.", variant: "destructive" });
      void queryClient.invalidateQueries({ queryKey: ["/api/sprints"] });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/tasks"] }),
  });
  
  const completedTasks = sprintTasks.filter((t) => t.status === "done");
  const totalPoints = sprintTasks.reduce((sum, t) => sum + (t.storyPoints || 0), 0);
  const completedPoints = completedTasks.reduce((sum, t) => sum + (t.storyPoints || 0), 0);
  const progress = totalPoints > 0 ? (completedPoints / totalPoints) * 100 : 0;

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };

  const getDaysRemaining = () => {
    const end = new Date(activeSprint.endDate);
    const now = new Date();
    return Math.max(0, Math.ceil((end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
  };

  return (
    <div className="space-y-6 p-4">
      <Card className="border-none bg-gradient-to-br from-primary/10 to-primary/5">
        <CardContent className="p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-xl font-semibold">{activeSprint.name}</h2>
              {activeSprint.goal && (
                <p className="text-sm text-muted-foreground mt-1">{activeSprint.goal}</p>
              )}
            </div>
            <div className="flex items-center gap-4 text-sm">
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-muted-foreground" />
                <span>{formatDate(activeSprint.startDate)} - {formatDate(activeSprint.endDate)}</span>
              </div>
              <Badge variant="outline" className="rounded-full">
                {getDaysRemaining()} days left
              </Badge>
            </div>
          </div>
          
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Sprint Progress</span>
              <span className="font-medium">{completedPoints} / {totalPoints} story points</span>
            </div>
            <Progress value={progress} className="h-2" />
          </div>
          
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-6">
            {statusColumns.slice(1).map((status) => {
              const count = sprintTasks.filter((t) => t.status === status).length;
              return (
                <div key={status} className="text-center">
                  <div className="text-2xl font-bold">{count}</div>
                  <div className="text-xs text-muted-foreground flex items-center justify-center gap-1">
                    {statusIcons[status]}
                    {taskStatusInfo[status].name}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <div className="space-y-3">
        <h3 ref={sprintBacklog} tabIndex={-1} className="font-semibold flex items-center gap-2 focus-visible:outline focus-visible:outline-2">
          <List className="h-4 w-4" />
          Sprint Backlog
        </h3>
        {sprintTasks.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="py-8 text-center text-muted-foreground">
              No tasks in this sprint yet
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-2">
            {sprintTasks.map((task) => (
              <Card key={task.id} data-testid={`card-sprint-task-${task.id}`}>
                <CardContent className="p-4 flex items-center gap-4">
                  <div className="shrink-0">
                    {statusIcons[task.status]}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium truncate">{task.title}</span>
                      {priorityIcons[task.priority]}
                    </div>
                    {task.description && (
                      <p className="text-sm text-muted-foreground truncate">{task.description}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {task.storyPoints && (
                      <Badge variant="secondary" className="rounded-full">
                        {task.storyPoints} SP
                      </Badge>
                    )}
                    {task.assignee && (
                      <div className="w-6 h-6 rounded-full bg-primary/20 flex items-center justify-center text-xs font-medium">
                        {task.assignee.split(" ").map(n => n[0]).join("")}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-3">
        <h3 className="font-semibold flex items-center gap-2">
          <Circle className="h-4 w-4 text-muted-foreground" />
          Product Backlog
        </h3>
        {backlog.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="py-8 text-center text-muted-foreground">
              {searching ? "No unassigned tasks match your search." : "No unassigned tasks. Use New Task to add work to the backlog."}
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-2">
            {backlog.map((task) => (
              <Card key={task.id} data-testid={`card-backlog-task-${task.id}`}>
                <CardContent className="flex flex-wrap items-center gap-3 p-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium truncate">{task.title}</span>
                      {priorityIcons[task.priority]}
                    </div>
                  </div>
                  {task.storyPoints && (
                    <Badge variant="outline" className="rounded-full shrink-0">
                      {task.storyPoints} SP
                    </Badge>
                  )}
                  <Button variant="outline" className="min-h-11 shrink-0"
                    aria-label={`Add to sprint (${task.title})`} aria-disabled={addTask.isPending || undefined}
                    onClick={(event) => {
                      if (!addTask.isPending) addTask.mutate({ id: task.id, trigger: event.currentTarget });
                    }}>
                    {addTask.isPending && addTask.variables.id === task.id ? "Adding…" : "Add to sprint"}
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CreateTaskDialog({ onSuccess, projectId }: { onSuccess: () => void; projectId?: string }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [status, setStatus] = useState<TaskStatus>("backlog");
  const [chosenProject, setChosenProject] = useState<string | null>(null);
  const { toast } = useToast();
  const { data: projects = [], isSuccess: projectsLoaded } = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  // Default to the project this page shows, or else the one last chosen in Files
  // or Draw, when this account still owns it; otherwise "No project", never another project.
  const remembered = projectId ?? readLastProject();
  const defaultProject = projects.some(p => p.id === remembered) ? remembered! : NO_PROJECT;
  const projectChoice = chosenProject ?? defaultProject;
  // A chosen project that has gone is not replaced: the task waits for a choice.
  const choiceMissing = projectsLoaded && projectChoice !== NO_PROJECT && !projects.some(p => p.id === projectChoice);

  const createMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/tasks", {
        title,
        description,
        priority,
        status,
        tags: [],
        ...(projectChoice !== NO_PROJECT ? { projectId: projectChoice } : {}),
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tasks"] });
      setOpen(false);
      setTitle("");
      setDescription("");
      setPriority("medium");
      setStatus("backlog");
      setChosenProject(null);
      onSuccess();
      toast({
        title: "Task created",
        description: "Your new task has been added.",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to create task.",
        variant: "destructive",
      });
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="gap-2 rounded-full shrink-0" aria-label="New Task" data-testid="button-create-task">
          <Plus className="h-4 w-4" />
          <span className="hidden sm:inline">New Task</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Create New Task</DialogTitle>
          <DialogDescription>Add a new task to your project backlog.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-4">
          <div className="space-y-2">
            <Label>Title</Label>
            <Input
              placeholder="Task title..."
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="input-task-title"
            />
          </div>
          <div className="space-y-2">
            <Label>Description</Label>
            <Textarea
              placeholder="Add a description..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="resize-none"
              data-testid="input-task-description"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="select-task-project">Project</Label>
            <Select value={choiceMissing ? undefined : projectChoice} onValueChange={setChosenProject}>
              <SelectTrigger id="select-task-project" data-testid="select-task-project" aria-invalid={choiceMissing || undefined}>
                <SelectValue placeholder="Choose a project" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PROJECT}>No project</SelectItem>
                {projects.map(p => (
                  <SelectItem key={p.id} value={p.id}>{p.title}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {choiceMissing && (
              <p className="text-xs text-destructive" role="alert" data-testid="task-project-missing">
                That project is no longer available. Choose another project or No project.
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Priority</Label>
              <Select value={priority} onValueChange={(v) => setPriority(v as TaskPriority)}>
                <SelectTrigger data-testid="select-task-priority">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["low", "medium", "high", "urgent"] as TaskPriority[]).map((p) => (
                    <SelectItem key={p} value={p} className="capitalize">
                      <div className="flex items-center gap-2">
                        {priorityIcons[p]}
                        {taskPriorityInfo[p].name}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as TaskStatus)}>
                <SelectTrigger data-testid="select-task-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {statusColumns.map((s) => (
                    <SelectItem key={s} value={s}>
                      <div className="flex items-center gap-2">
                        {statusIcons[s]}
                        {taskStatusInfo[s].name}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <Button
            className="w-full rounded-full"
            onClick={() => createMutation.mutate()}
            disabled={!title.trim() || choiceMissing || createMutation.isPending}
            data-testid="button-submit-task"
          >
            {createMutation.isPending ? "Creating..." : "Create Task"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function TasksPage() {
  const [view, setView] = useState<"kanban" | "scrum">("kanban");
  const [searchQuery, setSearchQuery] = useState("");
  const { toast } = useToast();
  // From a project's page: only its tasks. A project that is gone narrows nothing.
  const asked = new URLSearchParams(useSearch()).get("project");
  const projects = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  const project = projects.data?.find((p) => p.id === asked);
  const projectId = asked && (project || !projects.data) ? asked : undefined;

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const { data: tasks = [], isLoading: tasksLoading } = useQuery<Task[]>({
    queryKey: ["/api/tasks"],
  });

  const sprintsQuery = useQuery<Sprint[]>({
    queryKey: ["/api/sprints"],
  });
  const sprintState = sprintBoardState(sprintsQuery);
  const showKanban = () => {
    setView("kanban");
    // Keep focus on the control that now names the visible board.
    requestAnimationFrame(() => {
      const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="tab-kanban"]')).find((el) => el.offsetParent !== null);
      tab?.focus();
    });
  };

  const updateTaskMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: TaskStatus }) => {
      const response = await apiRequest("PATCH", `/api/tasks/${id}`, { status });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tasks"] });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update task.",
        variant: "destructive",
      });
    },
  });

  const handleStatusChange = (id: string, status: TaskStatus) => {
    updateTaskMutation.mutate({ id, status });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;

    const taskId = active.id as string;
    const overId = over.id as string;

    // In a multi-column Kanban, we usually want to know the target column.
    // If dropped over a task, the target status is that task's status.
    const activeTask = tasks.find(t => t.id === taskId);
    const overTask = tasks.find(t => t.id === overId);

    if (activeTask && overTask && activeTask.status !== overTask.status) {
      handleStatusChange(taskId, overTask.status);
    }
  };

  const filteredTasks = tasks.filter((task) =>
    (!projectId || task.projectId === projectId) && (
    task.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    (task.description ?? "").toLowerCase().includes(searchQuery.toLowerCase()))
  );

  if (tasksLoading) {
    return (
      <div className="flex-1 overflow-hidden flex flex-col">
        <div className="border-b px-4 py-3 flex items-center justify-between gap-4">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-9 w-28" />
        </div>
        <div className="flex-1 p-4 flex gap-4 overflow-x-auto">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="w-72 shrink-0">
              <Skeleton className="h-8 w-full mb-4" />
              <Skeleton className="h-24 w-full mb-2" />
              <Skeleton className="h-24 w-full mb-2" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-hidden flex flex-col">
      {/* Wraps by the space it actually has, not the viewport: with the sidebar
          open a 768 px tablet leaves about 480 px for this row (#153). */}
      <div className="border-b px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 shrink-0">
          <h1 className="text-xl font-semibold">Tasks</h1>
          <Tabs value={view} onValueChange={(v) => setView(v as "kanban" | "scrum")} className="hidden sm:block">
            <TabsList className="h-8">
              <TabsTrigger value="kanban" className="text-xs gap-1.5 px-3" aria-controls="tasks-view" data-testid="tab-kanban">
                <LayoutGrid className="h-3 w-3" />
                Kanban
              </TabsTrigger>
              <TabsTrigger value="scrum" className="text-xs gap-1.5 px-3" aria-controls="tasks-view" data-testid="tab-scrum">
                <Target className="h-3 w-3" />
                Scrum
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div className="flex items-center justify-end gap-2 grow basis-[18rem] min-w-0">
          <div className="relative flex-1 min-w-0 max-w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search tasks..."
              aria-label="Search tasks"
              className="pl-9 rounded-full"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              data-testid="input-search-tasks"
            />
          </div>
          <CreateTaskDialog onSuccess={() => {}} projectId={projectId} />
        </div>
      </div>

      {projectId && (
        <div className="flex flex-wrap items-center gap-x-4 border-b px-4 text-sm">
          <p className="min-w-0 py-2 [overflow-wrap:anywhere]">Only tasks of {project ? <Link href={`/projects/${projectId}`} className="underline underline-offset-4">{project.title}</Link> : "this project"}</p>
          <Link href="/tasks" className="inline-flex min-h-11 items-center underline underline-offset-4">Show all tasks</Link>
        </div>
      )}

      <div className="sm:hidden border-b px-4 py-2">
        <Tabs value={view} onValueChange={(v) => setView(v as "kanban" | "scrum")}>
          <TabsList className="w-full grid grid-cols-2">
            <TabsTrigger value="kanban" className="gap-1.5" aria-controls="tasks-view" data-testid="tab-kanban-mobile">
              <LayoutGrid className="h-4 w-4" />
              Kanban
            </TabsTrigger>
            <TabsTrigger value="scrum" className="gap-1.5" aria-controls="tasks-view" data-testid="tab-scrum-mobile">
              <Target className="h-4 w-4" />
              Scrum
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {view === "kanban" ? (
        <div id="tasks-view" role="tabpanel" aria-label="Kanban" tabIndex={0} className="flex-1 overflow-y-auto sm:overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2">
          <DndContext 
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <div className="flex flex-col sm:flex-row gap-6 sm:gap-3 p-4 min-w-full sm:min-w-max h-full">
              {statusColumns.map((status) => (
                <KanbanColumn
                  key={status}
                  status={status}
                  tasks={filteredTasks}
                  onStatusChange={handleStatusChange}
                />
              ))}
            </div>
          </DndContext>
        </div>
      ) : (
        <ScrollArea id="tasks-view" role="tabpanel" aria-label="Scrum" className="flex-1">
          {sprintState.kind === "active" ? (
            <SprintView tasks={filteredTasks} activeSprint={sprintState.sprint} searching={!!searchQuery.trim()} />
          ) : (
            <SprintBoardStatus
              state={sprintState.kind}
              retrying={sprintsQuery.isFetching}
              onRetry={() => void sprintsQuery.refetch()}
              onShowKanban={showKanban}
            />
          )}
        </ScrollArea>
      )}
    </div>
  );
}
