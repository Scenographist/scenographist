import { useState } from "react";
import { Copy, Check, Download, Image, Video, Box, User, Sparkles } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { ChatMessage as ChatMessageType, AIOutput } from "@shared/schema";

interface ChatMessageProps {
  message: ChatMessageType;
  layout?: "standard" | "compact" | "focused";
}

export function ChatMessage({ message, layout = "standard" }: ChatMessageProps) {
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);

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

  const getOutputIcon = (type: AIOutput["type"]) => {
    switch (type) {
      case "image":
        return <Image className="h-4 w-4" />;
      case "video":
        return <Video className="h-4 w-4" />;
      case "cad":
        return <Box className="h-4 w-4" />;
    }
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

        {message.outputs && message.outputs.length > 0 && (
          <div className="grid gap-3 w-full">
            {message.outputs.map((output) => (
              <Card key={output.id} className="overflow-hidden">
                <CardContent className="p-0">
                  {output.type === "image" && (
                    <div className="relative aspect-video bg-muted">
                      <img
                        src={output.url}
                        alt={output.prompt}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}
                  {output.type === "video" && (
                    <div className="relative aspect-video bg-muted flex items-center justify-center">
                      <Video className="h-12 w-12 text-muted-foreground" />
                      <Badge className="absolute top-2 right-2">Video</Badge>
                    </div>
                  )}
                  {output.type === "cad" && (
                    <div className="relative aspect-video bg-muted flex items-center justify-center">
                      <Box className="h-12 w-12 text-muted-foreground" />
                      <Badge className="absolute top-2 right-2">{output.format}</Badge>
                    </div>
                  )}
                  <div className="p-3 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground min-w-0">
                      {getOutputIcon(output.type)}
                      <span className="truncate">{output.prompt}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => copyPrompt(output.prompt, output.id)}
                        data-testid={`button-copy-prompt-${output.id}`}
                      >
                        {copiedPrompt === output.id ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        data-testid={`button-download-${output.id}`}
                      >
                        <Download className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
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
