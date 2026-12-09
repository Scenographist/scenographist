import { useRef, useState, useLayoutEffect, useCallback, type PointerEvent } from "react";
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
  Image,
  FileCode,
  Sparkles,
  MousePointer2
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

// The sketch is an 800 × 600 document. Only its CSS display size changes: device
// rotation must not reset the bitmap, crop actions or progressively round points.
const drawingSize = { width: 800, height: 600 };

function paintAction(ctx: CanvasRenderingContext2D, action: DrawAction) {
  const start = action.points[0];
  if (!start) return;
  ctx.strokeStyle = action.color;
  ctx.lineWidth = action.strokeWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (action.type === "path") {
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    for (const point of action.points) ctx.lineTo(point.x, point.y);
    ctx.stroke();
  } else if (action.endPoint) {
    const end = action.endPoint;
    if (action.type === "rectangle") {
      ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
    } else {
      ctx.beginPath();
      if (action.type === "line") {
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
      } else {
        ctx.arc(start.x, start.y, Math.hypot(end.x - start.x, end.y - start.y), 0, Math.PI * 2);
      }
      ctx.stroke();
    }
  }
}

export default function DrawPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const activeStroke = useRef<{ pointerId: number; action: DrawAction } | null>(null);
  const committedActions = useRef<DrawAction[]>([]);
  const displaySize = useRef(drawingSize);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#000000");
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [actions, setActions] = useState<DrawAction[]>([]);
  const [redoStack, setRedoStack] = useState<DrawAction[]>([]);
  const [canvasSize, setCanvasSize] = useState(drawingSize);
  const [isGenerating, setIsGenerating] = useState(false);
  const { toast } = useToast();

  const redrawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const action of committedActions.current) paintAction(ctx, action);
    if (activeStroke.current) paintAction(ctx, activeStroke.current.action);
  }, []);

  const releaseStroke = useCallback(() => {
    const stroke = activeStroke.current;
    // Clear first: releasing capture also dispatches lostpointercapture.
    activeStroke.current = null;
    if (stroke && canvasRef.current?.hasPointerCapture(stroke.pointerId)) {
      canvasRef.current.releasePointerCapture(stroke.pointerId);
    }
  }, []);

  const cancelDrawing = useCallback((pointerId?: number) => {
    if (pointerId !== undefined && activeStroke.current?.pointerId !== pointerId) return;
    releaseStroke();
    redrawCanvas();
  }, [releaseStroke, redrawCanvas]);

  useLayoutEffect(() => {
    committedActions.current = actions;
    redrawCanvas();
  }, [actions, redrawCanvas]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const fit = (width: number, height: number) => {
      // ResizeObserver reports the content box; reserve the Card's 1px borders.
      const scale = Math.min(Math.max(1, width - 2) / drawingSize.width,
        Math.max(1, height - 2) / drawingSize.height, 1);
      const next = { width: drawingSize.width * scale, height: drawingSize.height * scale };
      if (next.width === displaySize.current.width && next.height === displaySize.current.height) return;
      cancelDrawing();
      displaySize.current = next;
      setCanvasSize(next);
    };
    const style = getComputedStyle(container);
    fit(container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      container.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
    const observer = new ResizeObserver(([entry]) => fit(entry.contentRect.width, entry.contentRect.height));
    observer.observe(container);
    const onBlur = () => cancelDrawing();
    window.addEventListener("blur", onBlur);
    return () => {
      observer.disconnect();
      window.removeEventListener("blur", onBlur);
      releaseStroke();
    };
  }, [cancelDrawing, releaseStroke]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Own touch gestures only on the drawing surface. In Chromium, CSS
    // touch-action can suppress scrolling yet still leave a fling that consumes
    // the next toolbar tap. Native non-passive listeners prevent that default
    // gesture; React's delegated touch listeners are passive.
    const ownTouch = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    canvas.addEventListener("touchstart", ownTouch, { passive: false });
    canvas.addEventListener("touchmove", ownTouch, { passive: false });
    return () => {
      canvas.removeEventListener("touchstart", ownTouch);
      canvas.removeEventListener("touchmove", ownTouch);
    };
  }, []);

  const pointerPosition = (e: PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = e.currentTarget, rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(canvas.width, (e.clientX - rect.left) * canvas.width / rect.width)),
      y: Math.max(0, Math.min(canvas.height, (e.clientY - rect.top) * canvas.height / rect.height))
    };
  };

  const startDrawing = (e: PointerEvent<HTMLCanvasElement>) => {
    // A palm/second contact or another device cannot take over a live stroke.
    if (!e.isPrimary || e.button !== 0 || activeStroke.current || tool === "select") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const start = pointerPosition(e);
    activeStroke.current = { pointerId: e.pointerId, action: {
      type: tool === "pen" || tool === "eraser" ? "path" : tool,
      points: [start], endPoint: start,
      color: tool === "eraser" ? "#ffffff" : color,
      strokeWidth: tool === "eraser" ? strokeWidth * 3 : strokeWidth,
    } };
    redrawCanvas();
  };

  const updateStroke = (e: PointerEvent<HTMLCanvasElement>) => {
    const stroke = activeStroke.current;
    if (!stroke || stroke.pointerId !== e.pointerId) return false;
    const point = pointerPosition(e);
    if (stroke.action.type === "path") stroke.action.points.push(point);
    else stroke.action.endPoint = point;
    return true;
  };

  const draw = (e: PointerEvent<HTMLCanvasElement>) => {
    if (updateStroke(e)) redrawCanvas();
  };

  const stopDrawing = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!updateStroke(e)) return;
    const action = activeStroke.current!.action;
    releaseStroke();
    setActions(previous => [...previous, action]);
    setRedoStack([]);
  };

  const undo = () => {
    cancelDrawing();
    if (actions.length === 0) return;
    const lastAction = actions[actions.length - 1];
    setActions(actions.slice(0, -1));
    setRedoStack([...redoStack, lastAction]);
  };

  const redo = () => {
    cancelDrawing();
    if (redoStack.length === 0) return;
    const lastRedo = redoStack[redoStack.length - 1];
    setRedoStack(redoStack.slice(0, -1));
    setActions([...actions, lastRedo]);
  };

  const clearCanvas = () => {
    cancelDrawing();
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
    <div className="flex flex-col h-full min-h-0 min-w-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b shrink-0">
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

      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
        <div
          role="toolbar"
          aria-orientation="vertical"
          aria-label="Drawing tools"
          // #155: buttons keep their size; a short (landscape phone) screen gets three columns, so nothing scrolls under a scrollbar.
          className="w-14 border-r flex flex-col items-center py-3 gap-1 shrink-0 overflow-y-auto [&>*]:shrink-0 [@media(max-height:500px)]:w-[8.75rem] [@media(max-height:500px)]:grid [@media(max-height:500px)]:grid-cols-3 [@media(max-height:500px)]:content-start [@media(max-height:500px)]:justify-items-center [@media(max-height:500px)]:px-1 [@media(max-height:500px)]:py-2"
        >
          {tools.map((t) => (
            <Tooltip key={t.id}>
              <TooltipTrigger asChild>
                <Button
                  variant={tool === t.id ? "default" : "ghost"}
                  size="icon"
                  onClick={() => { cancelDrawing(); setTool(t.id); }}
                  aria-label={t.label}
                  aria-pressed={tool === t.id}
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

          <div className="w-8 h-px bg-border my-2 [@media(max-height:500px)]:hidden" aria-hidden="true" />

          <Popover>
            <PopoverTrigger asChild>
              <Button 
                variant="ghost" 
                size="icon"
                aria-label="Colour"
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
                    aria-label={`Colour ${c}`}
                    aria-pressed={color === c}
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
                aria-label={`Stroke width, ${strokeWidth} px`}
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

          <div className="w-8 h-px bg-border my-2 [@media(max-height:500px)]:hidden" aria-hidden="true" />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={undo}
                disabled={actions.length === 0}
                aria-label="Undo"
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
                aria-label="Redo"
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
                aria-label="Download"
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
                aria-label="Clear"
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
          className="flex-1 min-h-0 min-w-0 bg-muted/30 p-4 overflow-hidden flex items-center justify-center"
        >
          <Card className="shrink-0 overflow-hidden shadow-lg">
            <canvas
              ref={canvasRef}
              width={drawingSize.width}
              height={drawingSize.height}
              style={{ width: canvasSize.width, height: canvasSize.height, touchAction: "none" }}
              className="block cursor-crosshair bg-white"
              onPointerDown={startDrawing}
              onPointerMove={draw}
              onPointerUp={stopDrawing}
              onPointerCancel={e => cancelDrawing(e.pointerId)}
              onLostPointerCapture={e => cancelDrawing(e.pointerId)}
              aria-label="Drawing canvas"
              data-testid="canvas-drawing"
            />
          </Card>
        </div>
      </div>
    </div>
  );
}
