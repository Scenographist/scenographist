import { useState } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clapperboard,
  Theater,
  Film,
  Home,
  Building2,
  Sparkles,
  Box,
  Users,
  Loader2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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

const steps = [
  { id: 1, name: "Category", description: "Select project type" },
  { id: 2, name: "Design Intent", description: "Define style and mood" },
  { id: 3, name: "Spatial", description: "Set dimensions" },
  { id: 4, name: "Chat Type", description: "Choose plan" },
  { id: 5, name: "Review", description: "Confirm details" },
];

export default function NewProject() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [currentStep, setCurrentStep] = useState(1);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<ProjectCategory | "">("");
  const [chatType, setChatType] = useState<ChatType>("concept");
  const [designIntent, setDesignIntent] = useState<DesignIntent>({
    styles: [],
    mood: "",
    colorPalette: "",
    budgetLevel: "medium",
  });
  const [spatialConstraints, setSpatialConstraints] = useState<SpatialConstraints>({});

  const createProjectMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/projects", {
        title,
        category,
        chatType,
        designIntent,
        spatialConstraints,
      });
      return response.json() as Promise<Project>;
    },
    onSuccess: (project) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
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

  const canProceed = () => {
    switch (currentStep) {
      case 1:
        return category !== "" && title.trim() !== "";
      case 2:
        return designIntent.styles.length > 0 && designIntent.mood.trim() !== "";
      case 3:
        return true;
      case 4:
        return chatType !== "";
      case 5:
        return true;
      default:
        return false;
    }
  };

  const handleNext = () => {
    if (currentStep < 5) {
      setCurrentStep((prev) => prev + 1);
    } else {
      createProjectMutation.mutate();
    }
  };

  const handleBack = () => {
    if (currentStep > 1) {
      setCurrentStep((prev) => prev - 1);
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

  return (
    <div className="flex-1 overflow-auto">
      <div className="p-6 max-w-4xl mx-auto space-y-8">
        <div className="flex items-center gap-4">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setLocation("/projects")}
            data-testid="button-back-to-projects"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Create New Project</h1>
            <p className="text-muted-foreground">
              Set up your scenography project in a few steps
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between">
          {steps.map((step, idx) => (
            <div key={step.id} className="flex items-center">
              <div className="flex flex-col items-center">
                <div
                  className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-medium transition-colors ${
                    currentStep > step.id
                      ? "bg-primary text-primary-foreground"
                      : currentStep === step.id
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {currentStep > step.id ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    step.id
                  )}
                </div>
                <span className="text-xs mt-2 text-center hidden sm:block">
                  {step.name}
                </span>
              </div>
              {idx < steps.length - 1 && (
                <div
                  className={`w-12 sm:w-24 h-0.5 mx-2 ${
                    currentStep > step.id ? "bg-primary" : "bg-muted"
                  }`}
                />
              )}
            </div>
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{steps[currentStep - 1].name}</CardTitle>
            <CardDescription>{steps[currentStep - 1].description}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {currentStep === 1 && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="title">Project Title</Label>
                  <Input
                    id="title"
                    placeholder="Enter project title..."
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    data-testid="input-project-title"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Category</Label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {(Object.entries(categoryInfo) as [ProjectCategory, { name: string; icon: string }][]).map(
                      ([key, info]) => {
                        const Icon = categoryIcons[key];
                        return (
                          <Card
                            key={key}
                            className={`cursor-pointer hover-elevate ${
                              category === key ? "ring-2 ring-primary" : ""
                            }`}
                            onClick={() => setCategory(key)}
                            data-testid={`card-category-${key}`}
                          >
                            <CardContent className="p-4 flex flex-col items-center gap-2 text-center">
                              <Icon className="h-8 w-8 text-muted-foreground" />
                              <span className="text-sm font-medium">{info.name}</span>
                            </CardContent>
                          </Card>
                        );
                      }
                    )}
                  </div>
                </div>
              </>
            )}

            {currentStep === 2 && (
              <>
                <div className="space-y-2">
                  <Label>Style (select multiple)</Label>
                  <div className="flex flex-wrap gap-2">
                    {styleOptions.map((style) => (
                      <Badge
                        key={style}
                        variant={designIntent.styles.includes(style) ? "default" : "outline"}
                        className="cursor-pointer capitalize"
                        onClick={() => toggleStyle(style)}
                        data-testid={`badge-style-${style}`}
                      >
                        {style}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="mood">Mood Keywords</Label>
                  <Textarea
                    id="mood"
                    placeholder="Describe the mood and atmosphere..."
                    value={designIntent.mood}
                    onChange={(e) =>
                      setDesignIntent((prev) => ({ ...prev, mood: e.target.value }))
                    }
                    data-testid="textarea-mood"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="colorPalette">Color Palette</Label>
                  <Input
                    id="colorPalette"
                    placeholder="e.g., Deep blues, warm golds, muted grays"
                    value={designIntent.colorPalette}
                    onChange={(e) =>
                      setDesignIntent((prev) => ({ ...prev, colorPalette: e.target.value }))
                    }
                    data-testid="input-color-palette"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="budget">Budget Level</Label>
                  <Select
                    value={designIntent.budgetLevel}
                    onValueChange={(value: "low" | "medium" | "high" | "unlimited") =>
                      setDesignIntent((prev) => ({ ...prev, budgetLevel: value }))
                    }
                  >
                    <SelectTrigger data-testid="select-budget">
                      <SelectValue placeholder="Select budget level" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="unlimited">Unlimited</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </>
            )}

            {currentStep === 3 && (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="width">Width (m)</Label>
                  <Input
                    id="width"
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
                <div className="space-y-2">
                  <Label htmlFor="depth">Depth (m)</Label>
                  <Input
                    id="depth"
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
                <div className="space-y-2">
                  <Label htmlFor="height">Height (m)</Label>
                  <Input
                    id="height"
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
                <div className="space-y-2">
                  <Label htmlFor="capacity">Audience Capacity</Label>
                  <Input
                    id="capacity"
                    type="number"
                    placeholder="Optional"
                    value={spatialConstraints.audienceCapacity || ""}
                    onChange={(e) =>
                      setSpatialConstraints((prev) => ({
                        ...prev,
                        audienceCapacity: e.target.value
                          ? parseInt(e.target.value)
                          : undefined,
                      }))
                    }
                    data-testid="input-capacity"
                  />
                </div>
              </div>
            )}

            {currentStep === 4 && (
              <div className="grid gap-4">
                {(Object.entries(chatTypeInfo) as [ChatType, typeof chatTypeInfo[ChatType]][]).map(
                  ([key, info]) => (
                    <Card
                      key={key}
                      className={`cursor-pointer hover-elevate ${
                        chatType === key ? "ring-2 ring-primary" : ""
                      }`}
                      onClick={() => setChatType(key)}
                      data-testid={`card-chattype-${key}`}
                    >
                      <CardContent className="p-6">
                        <div className="flex items-start gap-4">
                          <div className="w-12 h-12 rounded-md bg-muted flex items-center justify-center shrink-0">
                            {key === "concept" && <Sparkles className="h-6 w-6" />}
                            {key === "studio" && <Box className="h-6 w-6" />}
                            {key === "production" && <Users className="h-6 w-6" />}
                          </div>
                          <div className="flex-1">
                            <div className="flex items-center gap-2 mb-1">
                              <h3 className="font-semibold">{info.name}</h3>
                              {key === "production" && (
                                <Badge variant="default">Recommended</Badge>
                              )}
                            </div>
                            <p className="text-sm text-muted-foreground mb-3">
                              {info.description}
                            </p>
                            <ul className="space-y-1">
                              {info.features.map((feature, idx) => (
                                <li
                                  key={idx}
                                  className="text-sm text-muted-foreground flex items-center gap-2"
                                >
                                  <Check className="h-3 w-3 text-primary" />
                                  {feature}
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  )
                )}
              </div>
            )}

            {currentStep === 5 && (
              <div className="space-y-6">
                <div className="rounded-lg bg-muted p-4 font-mono text-sm overflow-auto max-h-96">
                  <pre>
                    {JSON.stringify(
                      {
                        title,
                        category,
                        chatType,
                        designIntent,
                        spatialConstraints,
                      },
                      null,
                      2
                    )}
                  </pre>
                </div>
                <p className="text-sm text-muted-foreground">
                  Review your project settings above. Click "Start Chat" to create your project
                  and begin designing with AI.
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="flex justify-between">
          <Button
            variant="outline"
            onClick={handleBack}
            disabled={currentStep === 1 || createProjectMutation.isPending}
            data-testid="button-prev-step"
          >
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back
          </Button>
          <Button
            onClick={handleNext}
            disabled={!canProceed() || createProjectMutation.isPending}
            data-testid="button-next-step"
          >
            {createProjectMutation.isPending ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Creating...
              </>
            ) : currentStep === 5 ? (
              <>
                Start Chat
                <Sparkles className="h-4 w-4 ml-2" />
              </>
            ) : (
              <>
                Next
                <ArrowRight className="h-4 w-4 ml-2" />
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
