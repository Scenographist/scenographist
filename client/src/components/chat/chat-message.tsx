import { useState } from "react";
import { Copy, Check, Download, Image, Video, Box, User, Sparkles, FileCode, Play, ExternalLink, Loader2, RefreshCw, Clapperboard, Cuboid } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import type { ChatMessage as ChatMessageType, AIOutput, FileAttachment } from "@shared/schema";

interface ChatMessageProps {
  message: ChatMessageType;
  layout?: "standard" | "compact" | "focused";
  isGenerating?: boolean;
  onAnimate?: (output: AIOutput) => void;
  onReiterate?: (output: AIOutput) => void;
  onCreateCAD?: (output: AIOutput) => void;
}

export function ChatMessage({ message, layout = "standard", isGenerating = false, onAnimate, onReiterate, onCreateCAD }: ChatMessageProps) {
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);
  const [imageError, setImageError] = useState<Record<string, boolean>>({});

  const isUser = message.role === "user";

  const formatTime = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });
  };

  const copyPrompt = async (prompt: string, outputId: string) => {
    await navigator.clipboard.writeText(prompt);
    setCopiedPrompt(outputId);
    setTimeout(() => setCopiedPrompt(null), 2000);
  };

  const getOutputIcon = (type: AIOutput["type"] | "3d") => {
    switch (type) {
      case "image":
        return <Image className="h-4 w-4" />;
      case "video":
        return <Video className="h-4 w-4" />;
      case "cad":
        return <FileCode className="h-4 w-4" />;
      case "3d":
        return <Box className="h-4 w-4" />;
      default:
        return <Box className="h-4 w-4" />;
    }
  };

  const handleDownload = (output: AIOutput) => {
    const link = document.createElement("a");
    link.href = output.url;
    let extension = output.format || "png";
    if (output.type === "image") extension = "png";
    else if (output.type === "video") extension = "mp4";
    else if (output.type === "cad") extension = output.format || "stl";
    else if ((output.type as string) === "3d") extension = output.format || "obj";
    link.download = `scenographist-${output.type}-${output.id}.${extension}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const renderAttachments = (attachments: FileAttachment[]) => {
    return (
      <div className="flex flex-wrap gap-2 mt-2">
        {attachments.map((attachment) => (
          <div
            key={attachment.id}
            className="flex items-center gap-2 bg-muted/50 rounded px-2 py-1 text-xs"
            data-testid={`attachment-${attachment.id}`}
          >
            {attachment.type === "image" ? (
              <Image className="h-3 w-3" />
            ) : attachment.type === "cad" ? (
              <FileCode className="h-3 w-3" />
            ) : (
              <Box className="h-3 w-3" />
            )}
            <span className="truncate max-w-[120px]">{attachment.name}</span>
          </div>
        ))}
      </div>
    );
  };

  if (layout === "compact") {
    return (
      <div className={`flex gap-3 py-1 px-2 hover:bg-muted/30 rounded-md transition-colors ${isUser ? "flex-row-reverse" : ""}`}>
        <div className="flex-1 min-w-0">
          <div className={`flex items-baseline gap-2 ${isUser ? "flex-row-reverse" : ""}`}>
            <span className="text-[10px] font-bold uppercase tracking-tighter text-muted-foreground shrink-0">{isUser ? "You" : "AI"}</span>
            <div className={`text-sm leading-snug break-words ${isUser ? "text-right" : ""}`}>
              {message.content}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`chat-message-enter flex gap-4 ${isUser ? "flex-row-reverse" : ""}`}
      data-testid={`message-${message.id}`}
    >
      <Avatar className="h-8 w-8 shrink-0">
        <AvatarFallback className={isUser ? "bg-primary text-primary-foreground" : "bg-accent text-accent-foreground"}>
          {isUser ? <User className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
        </AvatarFallback>
      </Avatar>

      <div className={`flex flex-col gap-2 max-w-[80%] ${isUser ? "items-end" : "items-start"}`}>
        <div
          className={`rounded-lg px-4 py-3 ${
            isUser
              ? "bg-primary text-primary-foreground"
              : "bg-card border"
          }`}
        >
          <p className="text-sm whitespace-pre-wrap">{message.content}</p>
        </div>

        {message.attachments && message.attachments.length > 0 && isUser && renderAttachments(message.attachments)}

        {isGenerating && !isUser && (
          <Card className="overflow-hidden w-full">
            <CardContent className="p-0">
              <div className="aspect-video bg-muted flex flex-col items-center justify-center gap-3">
                <Loader2 className="h-8 w-8 text-primary animate-spin" />
                <span className="text-sm text-muted-foreground">Generating your vision...</span>
              </div>
            </CardContent>
          </Card>
        )}

        {message.outputs && message.outputs.length > 0 && (
          <div className="grid gap-3 w-full">
            {message.outputs.map((output) => (
              <Card key={output.id} className="overflow-hidden" data-testid={`output-card-${output.id}`}>
                <CardContent className="p-0">
                  {output.type === "image" && (
                    <div className="relative aspect-video bg-muted">
                      {imageError[output.id] ? (
                        <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-muted-foreground">
                          <Image className="h-8 w-8" />
                          <span className="text-sm">Failed to load image</span>
                        </div>
                      ) : (
                        <img
                          src={output.url}
                          alt={output.prompt}
                          className="w-full h-full object-cover cursor-pointer hover:opacity-95 transition-opacity"
                          onError={() => setImageError(prev => ({ ...prev, [output.id]: true }))}
                          onClick={() => window.open(output.url, "_blank")}
                          data-testid={`image-output-${output.id}`}
                        />
                      )}
                      <Badge className="absolute top-2 right-2" variant="secondary">
                        {output.resolution || "1024x1024"}
                      </Badge>
                    </div>
                  )}
                  {output.type === "video" && (
                    <div className="relative aspect-video bg-muted">
                      {output.url.startsWith("data:video") || output.url.endsWith(".mp4") ? (
                        <video
                          src={output.url}
                          controls
                          className="w-full h-full object-cover"
                          data-testid={`video-output-${output.id}`}
                        >
                          Your browser does not support video playback.
                        </video>
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center gap-3">
                          <div className="relative">
                            <Video className="h-12 w-12 text-muted-foreground" />
                            <div className="absolute inset-0 flex items-center justify-center">
                              <Play className="h-6 w-6 text-primary" />
                            </div>
                          </div>
                          <span className="text-sm text-muted-foreground">Video ready</span>
                        </div>
                      )}
                      <Badge className="absolute top-2 right-2" variant="secondary">Video</Badge>
                    </div>
                  )}
                  {output.type === "cad" && (
                    <div className="relative aspect-video bg-muted flex flex-col items-center justify-center gap-3">
                      <FileCode className="h-12 w-12 text-muted-foreground" />
                      <div className="text-center">
                        <p className="text-sm font-medium">CAD File Ready</p>
                        <p className="text-xs text-muted-foreground">{output.format?.toUpperCase() || "STL"} format</p>
                      </div>
                      <Badge className="absolute top-2 right-2" variant="secondary">
                        {output.format?.toUpperCase() || "CAD"}
                      </Badge>
                    </div>
                  )}
                  {(output.type as string) === "3d" && (
                    <div className="relative aspect-video bg-muted flex flex-col items-center justify-center gap-3">
                      <Box className="h-12 w-12 text-muted-foreground" />
                      <div className="text-center">
                        <p className="text-sm font-medium">3D Model Ready</p>
                        <p className="text-xs text-muted-foreground">{output.format?.toUpperCase() || "OBJ"} format</p>
                      </div>
                      <Badge className="absolute top-2 right-2" variant="secondary">3D</Badge>
                    </div>
                  )}
                  <div className="p-3 flex items-center justify-between gap-2 border-t">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground min-w-0">
                      {getOutputIcon(output.type)}
                      <span className="truncate">{output.prompt}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => copyPrompt(output.prompt, output.id)}
                        data-testid={`button-copy-prompt-${output.id}`}
                      >
                        {copiedPrompt === output.id ? (
                          <Check className="h-4 w-4" />
                        ) : (
                          <Copy className="h-4 w-4" />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => handleDownload(output)}
                        data-testid={`button-download-${output.id}`}
                      >
                        <Download className="h-4 w-4" />
                      </Button>
                      {output.type === "image" && (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => window.open(output.url, "_blank")}
                          data-testid={`button-fullscreen-${output.id}`}
                        >
                          <ExternalLink className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                  {output.type === "image" && (onAnimate || onReiterate || onCreateCAD) && (
                    <div className="px-3 pb-3 flex flex-wrap gap-2">
                      {onAnimate && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1.5"
                          onClick={() => onAnimate(output)}
                          data-testid={`button-animate-${output.id}`}
                        >
                          <Clapperboard className="h-3.5 w-3.5" />
                          Animate
                        </Button>
                      )}
                      {onReiterate && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1.5"
                          onClick={() => onReiterate(output)}
                          data-testid={`button-reiterate-${output.id}`}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Reiterate
                        </Button>
                      )}
                      {onCreateCAD && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1.5"
                          onClick={() => onCreateCAD(output)}
                          data-testid={`button-create-cad-${output.id}`}
                        >
                          <Cuboid className="h-3.5 w-3.5" />
                          Create CAD
                        </Button>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        <span className="text-xs text-muted-foreground">
          {formatTime(message.createdAt)}
        </span>
      </div>
    </div>
  );
}
