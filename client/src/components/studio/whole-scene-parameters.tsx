import {generationCameraOptions as cameraOptions,generationLightingOptions as lightingOptions,generationMaterialOptions as materialOptions} from "@shared/schema";
import { ParameterChoices } from "./generate-controls";
import { useState, useRef, useEffect } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import {
  Send,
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
  HardDrive,
  Cloud,
  Settings2,
  Image,
  Video,
  Boxes,
  FileCode,
  Camera,
  Sun,
  Palette,
  ChevronDown,
  ChevronUp,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { LengthInput } from "@/components/ui/length-input";
import { useDisplayUnits } from "@/lib/units";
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo, styleOptions } from "@shared/schema";
import type {
  ProjectCategory,
  ChatType,
  DesignIntent,
  SpatialConstraints,
  Project,
  ProjectChat,
} from "@shared/schema";

const categoryIcons: Record<
  ProjectCategory,
  React.ComponentType<{ className?: string }>
> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};

const chatTypeIcons: Record<
  ChatType,
  React.ComponentType<{ className?: string }>
> = {
  concept: Sparkles,
  studio: Box,
  production: Users,
};

type GenerationMode = "image" | "video" | "3d" | "cad";

const generationModeIcons: Record<
  GenerationMode,
  React.ComponentType<{ className?: string }>
> = {
  image: Image,
  video: Video,
  "3d": Boxes,
  cad: FileCode,
};

export function useWholeSceneParameters(initialMessage = "") {
  const [outputOpen, setOutputOpen] = useState(true);
  const [message, setMessage] = useState(initialMessage);
  const [category, setCategory] = useState<ProjectCategory | null>(null);
  const [chatType, setChatType] = useState<ChatType>("concept");
  const [generationModes, setGenerationModes] = useState<GenerationMode[]>([
    "image",
  ]);
  const [designIntent, setDesignIntent] = useState<DesignIntent>({
    styles: [],
    mood: "",
    colorPalette: "",
    budgetLevel: "medium",
  });
  const [spatialConstraints, setSpatialConstraints] =
    useState<SpatialConstraints>({});
  const [camera, setCamera] = useState<string>("");
  const [lighting, setLighting] = useState<string>("");
  const [materials, setMaterials] = useState<string[]>([]);

  const injectToken = (tokenType: string, value: string) => {
    const tokenRegex = new RegExp(`\\[${tokenType}:[^\\]]*\\]`, "g");
    let newMessage = message.replace(tokenRegex, "").trim();

    if (value) {
      const token = `[${tokenType}:${value}]`;
      newMessage = token + (newMessage ? "\n" + newMessage : "");
    }

    setMessage(newMessage);
  };

  const injectMultiToken = (tokenType: string, values: string[]) => {
    const tokenRegex = new RegExp(`\\[${tokenType}:[^\\]]*\\]`, "g");
    let newMessage = message.replace(tokenRegex, "").trim();

    if (values.length > 0) {
      const token = `[${tokenType}:${values.join(",")}]`;
      newMessage = token + (newMessage ? "\n" + newMessage : "");
    }

    setMessage(newMessage);
  };

  const toggleGenerationMode = (mode: GenerationMode) => {
    const newModes = generationModes.includes(mode)
      ? generationModes.filter((m) => m !== mode)
      : [...generationModes, mode];
    setGenerationModes(newModes);

    if (newModes.length > 0) {
      injectToken("mode", newModes.join("+"));
    } else {
      injectToken("mode", "");
    }
  };

  const handleCategorySelect = (key: ProjectCategory) => {
    const newCategory = category === key ? null : key;
    setCategory(newCategory);
    if (newCategory) {
      injectToken("category", newCategory.replace("-", "_"));
    } else {
      injectToken("category", "");
    }
  };

  const handleStyleToggle = (style: string) => {
    const newStyles = designIntent.styles.includes(style)
      ? designIntent.styles.filter((s) => s !== style)
      : [...designIntent.styles, style];
    setDesignIntent((prev) => ({ ...prev, styles: newStyles }));
    injectMultiToken("style", newStyles);
  };

  const handleColorPaletteChange = (value: string) => {
    setDesignIntent((prev) => ({ ...prev, colorPalette: value }));
    if (value.trim()) {
      injectToken("color", value.replace(/\s+/g, "_").replace(/,\s*/g, ","));
    } else {
      injectToken("color", "");
    }
  };

  const handleBudgetChange = (
    value: "low" | "medium" | "high" | "unlimited",
  ) => {
    setDesignIntent((prev) => ({ ...prev, budgetLevel: value }));
    injectToken("budget", value);
  };

  const handleCameraChange = (value: string) => {
    setCamera(value);
    injectToken("camera", value);
  };

  const handleLightingChange = (value: string) => {
    setLighting(value);
    injectToken("lighting", value);
  };

  const handleMaterialToggle = (material: string) => {
    const newMaterials = materials.includes(material)
      ? materials.filter((m) => m !== material)
      : [...materials, material];
    setMaterials(newMaterials);
    injectMultiToken("materials", newMaterials);
  };

  const handleSpatialChange = (
    key: keyof SpatialConstraints,
    value: string,
  ) => {
    const numValue = value
      ? key === "audienceCapacity"
        ? parseInt(value)
        : parseFloat(value)
      : undefined;
    setSpatialConstraints((prev) => ({ ...prev, [key]: numValue }));

    const updatedConstraints = { ...spatialConstraints, [key]: numValue };
    const parts: string[] = [];
    if (updatedConstraints.width)
      parts.push(`width=${updatedConstraints.width}`);
    if (updatedConstraints.depth)
      parts.push(`depth=${updatedConstraints.depth}`);
    if (updatedConstraints.height)
      parts.push(`height=${updatedConstraints.height}`);
    if (updatedConstraints.audienceCapacity)
      parts.push(`capacity=${updatedConstraints.audienceCapacity}`);

    if (parts.length > 0) {
      injectToken("space", parts.join(","));
    } else {
      injectToken("space", "");
    }
  };

  return {
    message,
    setMessage,
    category,
    setCategory,
    chatType,
    setChatType,
    generationModes,
    setGenerationModes,
    designIntent,
    setDesignIntent,
    spatialConstraints,
    setSpatialConstraints,
    camera,
    setCamera,
    lighting,
    setLighting,
    materials,
    setMaterials,
    toggleGenerationMode,
    handleCategorySelect,
    handleStyleToggle,
    handleColorPaletteChange,
    handleBudgetChange,
    handleCameraChange,
    handleLightingChange,
    handleMaterialToggle,
    handleSpatialChange,
    outputOpen,
    setOutputOpen,
  };
}

export function WholeSceneParameters({
  value,
  onDone,
}: {
  value: ReturnType<typeof useWholeSceneParameters>;
  onDone?: () => void;
}) {
  const {
    message,
    setMessage,
    category,
    setCategory,
    chatType,
    setChatType,
    generationModes,
    setGenerationModes,
    designIntent,
    setDesignIntent,
    spatialConstraints,
    setSpatialConstraints,
    camera,
    setCamera,
    lighting,
    setLighting,
    materials,
    setMaterials,
    toggleGenerationMode,
    handleCategorySelect,
    handleStyleToggle,
    handleColorPaletteChange,
    handleBudgetChange,
    handleCameraChange,
    handleLightingChange,
    handleMaterialToggle,
    handleSpatialChange,
    outputOpen,
    setOutputOpen,
  } = value;
  const units = useDisplayUnits();
  return (
    <ScrollArea className="max-h-[60vh] pr-4">
      <div className="space-y-6 py-4">
        <div className="space-y-2">
          <Label className="flex items-center gap-2">
            <Boxes className="h-4 w-4" />
            Generation Mode
          </Label>
          <div className="grid grid-cols-2 gap-2">
            {(
              Object.entries(generationModeIcons) as [
                GenerationMode,
                React.ComponentType<{ className?: string }>,
              ][]
            ).map(([mode, Icon]) => (
              <Button
                key={mode}
                variant={generationModes.includes(mode) ? "default" : "outline"}
                aria-pressed={generationModes.includes(mode)}
                className="justify-start gap-2 rounded-md"
                onClick={() => toggleGenerationMode(mode)}
                data-testid={`sidebar-mode-${mode}`}
              >
                <Icon className="h-4 w-4" />
                <span className="capitalize">
                  {mode === "3d" ? "3D" : mode === "cad" ? "CAD" : mode}
                </span>
              </Button>
            ))}
          </div>
        </div>

        <Separator />

        <div className="space-y-2">
          <Label>Category</Label>
          <div className="grid grid-cols-2 gap-2">
            {(
              Object.entries(categoryInfo) as [
                ProjectCategory,
                { name: string },
              ][]
            ).map(([key, info]) => {
              const Icon = categoryIcons[key];
              return (
                <Button
                  key={key}
                  variant={category === key ? "default" : "outline"}
                  aria-pressed={category === key}
                  className="justify-start gap-2 rounded-md text-xs"
                  onClick={() => handleCategorySelect(key)}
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
            <ParameterChoices
              options={styleOptions}
              values={designIntent.styles}
              onToggle={handleStyleToggle}
              testIdPrefix="badge-style"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="colorPalette" className="flex items-center gap-2">
            <Palette className="h-4 w-4" />
            Color Palette
          </Label>
          <Input
            id="colorPalette"
            placeholder="e.g., deep blues, warm golds"
            value={designIntent.colorPalette}
            onChange={(e) => handleColorPaletteChange(e.target.value)}
            onBlur={(e) => handleColorPaletteChange(e.target.value)}
            data-testid="input-color-palette"
          />
        </div>

        <div className="space-y-2">
          <Label>Budget Level</Label>
          <Select
            value={designIntent.budgetLevel}
            onValueChange={handleBudgetChange}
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
          <Label className="flex items-center gap-2">
            <Camera className="h-4 w-4" />
            Camera / View
          </Label>
          <Select value={camera} onValueChange={handleCameraChange}>
            <SelectTrigger data-testid="select-camera">
              <SelectValue placeholder="Select camera angle" />
            </SelectTrigger>
            <SelectContent>
              {cameraOptions.map((opt) => (
                <SelectItem key={opt} value={opt} className="capitalize">
                  {opt.replace("_", " ")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label className="flex items-center gap-2">
            <Sun className="h-4 w-4" />
            Lighting Mood
          </Label>
          <Select value={lighting} onValueChange={handleLightingChange}>
            <SelectTrigger data-testid="select-lighting">
              <SelectValue placeholder="Select lighting mood" />
            </SelectTrigger>
            <SelectContent>
              {lightingOptions.map((opt) => (
                <SelectItem key={opt} value={opt} className="capitalize">
                  {opt.replace("_", " ")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label>Materials</Label>
          <div className="flex flex-wrap gap-1.5">
            <ParameterChoices
              options={materialOptions}
              values={materials}
              onToggle={handleMaterialToggle}
              testIdPrefix="badge-material"
            />
          </div>
        </div>

        <Separator />

        <div className="space-y-2">
          <Label>Spatial Constraints (optional)</Label>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs text-muted-foreground">Width ({units === "imperial" ? "ft & in" : "m"})</Label>
              <LengthInput aria-label="Spatial width" value={spatialConstraints.width} min={0.01} onCommit={v => handleSpatialChange("width", String(v))} onEmpty={() => handleSpatialChange("width", "")} data-testid="input-width" />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Depth ({units === "imperial" ? "ft & in" : "m"})</Label>
              <LengthInput aria-label="Spatial depth" value={spatialConstraints.depth} min={0.01} onCommit={v => handleSpatialChange("depth", String(v))} onEmpty={() => handleSpatialChange("depth", "")} data-testid="input-depth" />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">
                Height ({units === "imperial" ? "ft & in" : "m"})
              </Label>
              <LengthInput aria-label="Spatial height" value={spatialConstraints.height} min={0.01} onCommit={v => handleSpatialChange("height", String(v))} onEmpty={() => handleSpatialChange("height", "")} data-testid="input-height" />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Capacity</Label>
              <Input
                type="number"
                placeholder="0"
                value={spatialConstraints.audienceCapacity || ""}
                onChange={(e) =>
                  handleSpatialChange("audienceCapacity", e.target.value)
                }
                data-testid="input-capacity"
              />
            </div>
          </div>
        </div>

        <Collapsible open={outputOpen} onOpenChange={setOutputOpen}>
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              className="w-full justify-between p-0 h-auto"
              data-testid="button-output-settings"
            >
              <Label className="cursor-pointer">Output Settings</Label>
              {outputOpen ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3 pt-2">
            {generationModes.includes("image") && (
              <div className="space-y-2 p-3 rounded-md bg-muted/50">
                <Label className="text-xs text-muted-foreground flex items-center gap-2">
                  <Image className="h-3 w-3" />
                  Image Output
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  <Select defaultValue="4k">
                    <SelectTrigger
                      className="h-8 text-xs"
                      data-testid="select-image-resolution"
                    >
                      <SelectValue placeholder="Resolution" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1080p">1080p</SelectItem>
                      <SelectItem value="2k">2K</SelectItem>
                      <SelectItem value="4k">4K</SelectItem>
                      <SelectItem value="8k">8K</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select defaultValue="16:9">
                    <SelectTrigger
                      className="h-8 text-xs"
                      data-testid="select-image-aspect"
                    >
                      <SelectValue placeholder="Aspect" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1:1">1:1</SelectItem>
                      <SelectItem value="4:3">4:3</SelectItem>
                      <SelectItem value="16:9">16:9</SelectItem>
                      <SelectItem value="21:9">21:9</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {generationModes.includes("video") && (
              <div className="space-y-2 p-3 rounded-md bg-muted/50">
                <Label className="text-xs text-muted-foreground flex items-center gap-2">
                  <Video className="h-3 w-3" />
                  Video Output
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  <Select defaultValue="10">
                    <SelectTrigger
                      className="h-8 text-xs"
                      data-testid="select-video-duration"
                    >
                      <SelectValue placeholder="Duration" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="5">5 sec</SelectItem>
                      <SelectItem value="10">10 sec</SelectItem>
                      <SelectItem value="30">30 sec</SelectItem>
                      <SelectItem value="60">60 sec</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select defaultValue="24">
                    <SelectTrigger
                      className="h-8 text-xs"
                      data-testid="select-video-fps"
                    >
                      <SelectValue placeholder="FPS" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="24">24 fps</SelectItem>
                      <SelectItem value="30">30 fps</SelectItem>
                      <SelectItem value="60">60 fps</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {generationModes.includes("3d") && (
              <div className="space-y-2 p-3 rounded-md bg-muted/50">
                <Label className="text-xs text-muted-foreground flex items-center gap-2">
                  <Boxes className="h-3 w-3" />
                  3D Output
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  <Select defaultValue="glb">
                    <SelectTrigger
                      className="h-8 text-xs"
                      data-testid="select-3d-format"
                    >
                      <SelectValue placeholder="Format" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="glb">GLB</SelectItem>
                      <SelectItem value="fbx">FBX</SelectItem>
                      <SelectItem value="obj">OBJ</SelectItem>
                      <SelectItem value="usdz">USDZ</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select defaultValue="meters">
                    <SelectTrigger
                      className="h-8 text-xs"
                      data-testid="select-3d-scale"
                    >
                      <SelectValue placeholder="Scale" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="meters">Meters</SelectItem>
                      <SelectItem value="cm">Centimeters</SelectItem>
                      <SelectItem value="feet">Feet</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {generationModes.includes("cad") && (
              <div className="space-y-2 p-3 rounded-md bg-muted/50">
                <Label className="text-xs text-muted-foreground flex items-center gap-2">
                  <FileCode className="h-3 w-3" />
                  CAD Output
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  <Select defaultValue="dwg">
                    <SelectTrigger
                      className="h-8 text-xs"
                      data-testid="select-cad-format"
                    >
                      <SelectValue placeholder="Format" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="dwg">DWG</SelectItem>
                      <SelectItem value="dxf">DXF</SelectItem>
                      <SelectItem value="step">STEP</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select defaultValue="mm">
                    <SelectTrigger
                      className="h-8 text-xs"
                      data-testid="select-cad-units"
                    >
                      <SelectValue placeholder="Units" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="mm">Millimeters</SelectItem>
                      <SelectItem value="cm">Centimeters</SelectItem>
                      <SelectItem value="m">Meters</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
          </CollapsibleContent>
        </Collapsible>

        <Button
          className="w-full"
          onClick={() => onDone?.()}
          data-testid="button-close-settings"
        >
          Done
        </Button>
      </div>
    </ScrollArea>
  );
}
