import { useRef, useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Slider } from "@/components/ui/slider";
import { 
  Pencil, 
  Eraser, 
  Square, 
  Circle, 
  Minus, 
  Trash2, 
  Download, 
  Undo2, 
  Redo2,
  Palette,
  Image,
  FileCode,
  Sparkles,
  MousePointer2,
  Move
} from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";

type Tool = "select" | "pen" | "eraser" | "line" | "rectangle" | "circle";

interface Point {
  x: number;
  y: number;
}

interface DrawAction {
  type: "path" | "line" | "rectangle" | "circle";
  points: Point[];
  color: string;
  strokeWidth: number;
  endPoint?: Point;
}

const colors = [
  "#000000", "#ffffff", "#ef4444", "#f97316", "#eab308", 
  "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899"
];

export default function DrawPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#000000");
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [actions, setActions] = useState<DrawAction[]>([]);
  const [redoStack, setRedoStack] = useState<DrawAction[]>([]);
  const [currentPath, setCurrentPath] = useState<Point[]>([]);
  const [startPoint, setStartPoint] = useState<Point | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 600 });
  const [isGenerating, setIsGenerating] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    const updateCanvasSize = () => {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        setCanvasSize({
          width: Math.max(rect.width - 32, 400),
          height: Math.max(rect.height - 32, 300)
        });
      }
    };

    updateCanvasSize();
    window.addEventListener("resize", updateCanvasSize);
    return () => window.removeEventListener("resize", updateCanvasSize);
  }, []);

  const redrawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    actions.forEach((action) => {
      ctx.strokeStyle = action.color;
      ctx.lineWidth = action.strokeWidth;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      if (action.type === "path" && action.points.length > 0) {
        ctx.beginPath();
        ctx.moveTo(action.points[0].x, action.points[0].y);
        action.points.forEach((point) => {
          ctx.lineTo(point.x, point.y);
        });
        ctx.stroke();
      } else if (action.type === "line" && action.points.length > 0 && action.endPoint) {
        ctx.beginPath();
        ctx.moveTo(action.points[0].x, action.points[0].y);
        ctx.lineTo(action.endPoint.x, action.endPoint.y);
        ctx.stroke();
      } else if (action.type === "rectangle" && action.points.length > 0 && action.endPoint) {
        const width = action.endPoint.x - action.points[0].x;
        const height = action.endPoint.y - action.points[0].y;
        ctx.strokeRect(action.points[0].x, action.points[0].y, width, height);
      } else if (action.type === "circle" && action.points.length > 0 && action.endPoint) {
        const radius = Math.sqrt(
          Math.pow(action.endPoint.x - action.points[0].x, 2) +
          Math.pow(action.endPoint.y - action.points[0].y, 2)
        );
        ctx.beginPath();
        ctx.arc(action.points[0].x, action.points[0].y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
  }, [actions]);

  useEffect(() => {
    redrawCanvas();
  }, [redrawCanvas, canvasSize]);

  const getMousePos = (e: React.MouseEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    };
  };

  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (tool === "select") return;
    
    const pos = getMousePos(e);
    setIsDrawing(true);
    setStartPoint(pos);
    
    if (tool === "pen" || tool === "eraser") {
      setCurrentPath([pos]);
    }
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawing || tool === "select") return;
    
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const pos = getMousePos(e);

    if (tool === "pen" || tool === "eraser") {
      const newPath = [...currentPath, pos];
      setCurrentPath(newPath);

      ctx.strokeStyle = tool === "eraser" ? "#ffffff" : color;
      ctx.lineWidth = tool === "eraser" ? strokeWidth * 3 : strokeWidth;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      if (currentPath.length > 0) {
        ctx.beginPath();
        ctx.moveTo(currentPath[currentPath.length - 1].x, currentPath[currentPath.length - 1].y);
        ctx.lineTo(pos.x, pos.y);
        ctx.stroke();
      }
    } else if (startPoint) {
      redrawCanvas();
      
      ctx.strokeStyle = color;
      ctx.lineWidth = strokeWidth;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      if (tool === "line") {
        ctx.beginPath();
        ctx.moveTo(startPoint.x, startPoint.y);
        ctx.lineTo(pos.x, pos.y);
        ctx.stroke();
      } else if (tool === "rectangle") {
        const width = pos.x - startPoint.x;
        const height = pos.y - startPoint.y;
        ctx.strokeRect(startPoint.x, startPoint.y, width, height);
      } else if (tool === "circle") {
        const radius = Math.sqrt(
          Math.pow(pos.x - startPoint.x, 2) + Math.pow(pos.y - startPoint.y, 2)
        );
        ctx.beginPath();
        ctx.arc(startPoint.x, startPoint.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  };

  const stopDrawing = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    
    const pos = getMousePos(e);
    let newAction: DrawAction | null = null;

    if (tool === "pen" && currentPath.length > 0) {
      newAction = {
        type: "path",
        points: [...currentPath, pos],
        color,
        strokeWidth
      };
    } else if (tool === "eraser" && currentPath.length > 0) {
      newAction = {
        type: "path",
        points: [...currentPath, pos],
        color: "#ffffff",
        strokeWidth: strokeWidth * 3
      };
    } else if (startPoint) {
      if (tool === "line") {
        newAction = {
          type: "line",
          points: [startPoint],
          endPoint: pos,
          color,
          strokeWidth
        };
      } else if (tool === "rectangle") {
        newAction = {
          type: "rectangle",
          points: [startPoint],
          endPoint: pos,
          color,
          strokeWidth
        };
      } else if (tool === "circle") {
        newAction = {
          type: "circle",
          points: [startPoint],
          endPoint: pos,
          color,
          strokeWidth
        };
      }
    }

    if (newAction) {
      setActions([...actions, newAction]);
      setRedoStack([]);
    }

    setIsDrawing(false);
    setCurrentPath([]);
    setStartPoint(null);
  };

  const undo = () => {
    if (actions.length === 0) return;
    const lastAction = actions[actions.length - 1];
    setActions(actions.slice(0, -1));
    setRedoStack([...redoStack, lastAction]);
  };

  const redo = () => {
    if (redoStack.length === 0) return;
    const lastRedo = redoStack[redoStack.length - 1];
    setRedoStack(redoStack.slice(0, -1));
    setActions([...actions, lastRedo]);
  };

  const clearCanvas = () => {
    setActions([]);
    setRedoStack([]);
    redrawCanvas();
  };

  const downloadImage = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    const link = document.createElement("a");
    link.download = "scenographist-sketch.png";
    link.href = canvas.toDataURL("image/png");
    link.click();
  };

  const generateFromSketch = async (type: "vector" | "image") => {
    setIsGenerating(true);
    
    try {
      const canvas = canvasRef.current;
      if (!canvas) throw new Error("No canvas");
      
      const imageData = canvas.toDataURL("image/png");
      const sketchName = `sketch-${Date.now()}.png`;
      
      // Create a new project
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          title: `Sketch - ${new Date().toLocaleDateString()}`,
          category: "set-design",
          chatType: "concept",
          designIntent: { styles: [], mood: "", colorPalette: "", budgetLevel: "medium" },
          spatialConstraints: {},
        }),
      });
      
      if (!response.ok) throw new Error("Failed to create project");
      const project = await response.json();
      
      // Store sketch as human output (localStorage for persistence)
      const humanOutputs = [{
        id: `sketch-${Date.now()}`,
        name: sketchName,
        type: "image",
        url: imageData,
      }];
      localStorage.setItem(`project_${project.id}_human_outputs`, JSON.stringify(humanOutputs));
      
      // Store initial prompt to auto-send
      const prompt = `Generate a professional scenography ${type === "vector" ? "CAD file" : "rendered image"} based on my attached sketch.`;
      sessionStorage.setItem(`project_${project.id}_initial_prompt`, prompt);
      
      toast({
        title: "Project Created",
        description: `Sketch exported to "${project.title}"`,
      });

      // Navigate to the project
      window.location.href = `/projects/${project.id}`;
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to create project from sketch.",
        variant: "destructive"
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const tools: { id: Tool; icon: typeof Pencil; label: string }[] = [
    { id: "select", icon: MousePointer2, label: "Select" },
    { id: "pen", icon: Pencil, label: "Pen" },
    { id: "eraser", icon: Eraser, label: "Eraser" },
    { id: "line", icon: Minus, label: "Line" },
    { id: "rectangle", icon: Square, label: "Rectangle" },
    { id: "circle", icon: Circle, label: "Circle" },
  ];

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b shrink-0">
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-semibold">Drawing Board</h1>
          <Badge variant="secondary" className="text-xs">Beta</Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="rounded-full"
            onClick={() => generateFromSketch("vector")}
            disabled={isGenerating || actions.length === 0}
            data-testid="button-generate-vector"
          >
            <FileCode className="h-4 w-4 mr-2" />
            Generate Vector
          </Button>
          <Button
            size="sm"
            className="rounded-full"
            onClick={() => generateFromSketch("image")}
            disabled={isGenerating || actions.length === 0}
            data-testid="button-generate-image"
          >
            {isGenerating ? (
              <Sparkles className="h-4 w-4 mr-2 animate-pulse" />
            ) : (
              <Image className="h-4 w-4 mr-2" />
            )}
            Generate Image
          </Button>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        <div className="w-14 border-r flex flex-col items-center py-3 gap-1 shrink-0">
          {tools.map((t) => (
            <Tooltip key={t.id}>
              <TooltipTrigger asChild>
                <Button
                  variant={tool === t.id ? "default" : "ghost"}
                  size="icon"
                  onClick={() => setTool(t.id)}
                  data-testid={`button-tool-${t.id}`}
                >
                  <t.icon className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>{t.label}</p>
              </TooltipContent>
            </Tooltip>
          ))}

          <div className="w-8 h-px bg-border my-2" />

          <Popover>
            <PopoverTrigger asChild>
              <Button 
                variant="ghost" 
                size="icon"
                data-testid="button-color-picker"
              >
                <div 
                  className="h-5 w-5 rounded-md border"
                  style={{ backgroundColor: color }}
                />
              </Button>
            </PopoverTrigger>
            <PopoverContent side="right" className="w-auto p-2">
              <div className="grid grid-cols-5 gap-1">
                {colors.map((c) => (
                  <button
                    key={c}
                    className={`h-6 w-6 rounded-md border-2 ${
                      color === c ? "border-primary" : "border-transparent"
                    }`}
                    style={{ backgroundColor: c }}
                    onClick={() => setColor(c)}
                    data-testid={`button-color-${c}`}
                  />
                ))}
              </div>
            </PopoverContent>
          </Popover>

          <Popover>
            <PopoverTrigger asChild>
              <Button 
                variant="ghost" 
                size="icon"
                data-testid="button-stroke-width"
              >
                <div className="flex items-center justify-center">
                  <div 
                    className="rounded-full bg-foreground"
                    style={{ 
                      width: Math.min(strokeWidth * 2, 16), 
                      height: Math.min(strokeWidth * 2, 16) 
                    }}
                  />
                </div>
              </Button>
            </PopoverTrigger>
            <PopoverContent side="right" className="w-48 p-3">
              <div className="space-y-2">
                <div className="text-sm font-medium">Stroke Width: {strokeWidth}px</div>
                <Slider
                  value={[strokeWidth]}
                  onValueChange={(v) => setStrokeWidth(v[0])}
                  min={1}
                  max={20}
                  step={1}
                  data-testid="slider-stroke-width"
                />
              </div>
            </PopoverContent>
          </Popover>

          <div className="w-8 h-px bg-border my-2" />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={undo}
                disabled={actions.length === 0}
                data-testid="button-undo"
              >
                <Undo2 className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p>Undo</p>
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={redo}
                disabled={redoStack.length === 0}
                data-testid="button-redo"
              >
                <Redo2 className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p>Redo</p>
            </TooltipContent>
          </Tooltip>

          <div className="flex-1" />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={downloadImage}
                disabled={actions.length === 0}
                data-testid="button-download"
              >
                <Download className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p>Download</p>
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={clearCanvas}
                disabled={actions.length === 0}
                data-testid="button-clear"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p>Clear</p>
            </TooltipContent>
          </Tooltip>
        </div>

        <div 
          ref={containerRef}
          className="flex-1 bg-muted/30 p-4 overflow-auto flex items-center justify-center"
        >
          <Card className="overflow-hidden shadow-lg">
            <canvas
              ref={canvasRef}
              width={canvasSize.width}
              height={canvasSize.height}
              className="cursor-crosshair bg-white"
              onMouseDown={startDrawing}
              onMouseMove={draw}
              onMouseUp={stopDrawing}
              onMouseLeave={stopDrawing}
              data-testid="canvas-drawing"
            />
          </Card>
        </div>
      </div>
    </div>
  );
}
