import { useState, useRef, useCallback, useMemo } from "react";
import { Send, Paperclip, Image, Box, X, Upload, Wand2, Zap, Crown, Loader2, Check, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import type { ChatType, FileAttachment } from "@shared/schema";
import { chatTypeInfo } from "@shared/schema";
import { sanitizeInput, sanitizeFileName } from "@/lib/sanitize";
import { LIMITS } from "@/lib/constants";

interface ChatInputProps {
  chatType: ChatType;
  onSendMessage: (message: string, attachments?: FileAttachment[]) => void;
  disabled?: boolean;
}

const chatTypeIcons: Record<ChatType, React.ComponentType<{ className?: string }>> = {
  concept: Wand2,
  studio: Zap,
  production: Crown,
};

export function ChatInput({ chatType, onSendMessage, disabled }: ChatInputProps) {
  const [message, setMessage] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [attachments, setAttachments] = useState<FileAttachment[]>([]);
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const TierIcon = chatTypeIcons[chatType];

  const handleSubmit = useCallback(() => {
    const trimmed = message.trim();
    if (trimmed || attachments.length > 0) {
      const sanitizedMessage = sanitizeInput(trimmed).slice(0, LIMITS.MAX_MESSAGE_LENGTH);
      onSendMessage(sanitizedMessage, attachments.length > 0 ? attachments : undefined);
      setMessage("");
      setAttachments([]);
    }
  }, [message, attachments, onSendMessage]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    
    const files = Array.from(e.dataTransfer.files);
    handleFiles(files);
  }, []);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      handleFiles(Array.from(e.target.files));
    }
  };

  const handleFiles = useCallback((files: File[]) => {
    const validFiles = files
      .filter(file => file.size <= LIMITS.MAX_FILE_SIZE_MB * 1024 * 1024)
      .slice(0, LIMITS.MAX_FILES_PER_UPLOAD);
    
    const newAttachments: FileAttachment[] = validFiles.map((file) => ({
      id: `file-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: sanitizeFileName(file.name),
      type: getFileType(file),
      size: file.size,
      url: URL.createObjectURL(file),
    }));
    setAttachments((prev) => [...prev, ...newAttachments].slice(0, LIMITS.MAX_FILES_PER_UPLOAD));
  }, []);

  const getFileType = (file: File): FileAttachment["type"] => {
    if (file.type.startsWith("image/")) return "image";
    if (file.name.match(/\.(dxf|dwg|obj|stl)$/i)) return "cad";
    if (file.type === "application/pdf") return "pdf";
    return "other";
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const chatFeatures = chatTypeInfo[chatType];

  return (
    <div
      className={`border-t bg-background p-4 ${isDragging ? "drop-zone-active" : ""}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="absolute inset-0 bg-primary/5 flex items-center justify-center z-10 pointer-events-none">
          <div className="flex flex-col items-center gap-2">
            <Upload className="h-8 w-8 text-primary" />
            <span className="text-sm font-medium">Drop files here</span>
          </div>
        </div>
      )}

      <div className="max-w-3xl mx-auto space-y-3">
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((attachment) => (
              <div
                key={attachment.id}
                className="flex items-center gap-2 bg-muted rounded-full px-3 py-1.5 text-sm"
                data-testid={`attachment-${attachment.id}`}
              >
                {attachment.type === "image" && <Image className="h-3 w-3" />}
                {attachment.type === "cad" && <Box className="h-3 w-3" />}
                <span className="truncate max-w-32">{attachment.name}</span>
                <span className="text-muted-foreground text-xs">
                  ({formatFileSize(attachment.size)})
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="rounded-full"
                  onClick={() => removeAttachment(attachment.id)}
                  data-testid={`button-remove-attachment-${attachment.id}`}
                >
                  <X className="h-3 w-3" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="relative flex items-start gap-2 rounded-[28px] border bg-background p-1.5 min-h-[44px]">
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0 rounded-full mt-0.5"
            onClick={() => fileInputRef.current?.click()}
            disabled={disabled}
            data-testid="button-attach-file"
          >
            <Paperclip className="h-4 w-4" />
          </Button>
          
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,.dxf,.dwg,.obj,.stl,.pdf"
            onChange={handleFileSelect}
            className="hidden"
          />
          
          <div className="flex-1 min-w-0 py-1.5">
            <Textarea
              ref={textareaRef}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                if (textareaRef.current) {
                  textareaRef.current.style.height = "auto";
                  textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder="Describe your vision..."
              className="min-h-[24px] max-h-[400px] resize-none border-0 focus-visible:ring-0 focus-visible:ring-offset-0 p-0 text-sm w-full bg-transparent overflow-y-auto shadow-none"
              rows={1}
              disabled={disabled}
              data-testid="textarea-chat-input"
            />
          </div>
          
          <div className="flex items-center gap-1 shrink-0 mt-auto mb-0.5">
            <Popover open={tierPopoverOpen} onOpenChange={setTierPopoverOpen}>
              <PopoverTrigger asChild>
                <Button 
                  variant="outline" 
                  className="rounded-full size-8 shrink-0 flex items-center justify-center p-0"
                  data-testid="button-tier-selector"
                >
                  <TierIcon className="h-4 w-4 shrink-0" />
                  <span className="capitalize hidden sm:hidden text-[11px] font-medium">{chatType}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent 
                align="center" 
                side="top"
                sideOffset={8}
                className="w-[calc(100vw-2rem)] sm:w-80 p-0"
                data-testid="popover-tier-options"
              >
                <div className="p-2 space-y-1">
                  {(Object.entries(chatTypeInfo) as [ChatType, typeof chatTypeInfo[ChatType]][]).map(
                    ([key, info]) => {
                      const Icon = chatTypeIcons[key];
                      return (
                        <button
                          key={key}
                          className={`w-full flex items-start gap-3 p-3 rounded-md text-left hover-elevate transition-colors ${
                            chatType === key ? "bg-accent" : ""
                          }`}
                          onClick={() => {
                            setTierPopoverOpen(false);
                          }}
                          data-testid={`option-tier-${key}`}
                        >
                          <Icon className="h-5 w-5 mt-0.5 shrink-0" />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-medium">{info.name}</span>
                              {chatType === key && (
                                <Check className="h-4 w-4 text-primary" />
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {info.description}
                            </p>
                          </div>
                        </button>
                      );
                    }
                  )}
                </div>
                <Separator />
                <div className="p-3">
                  <div className="flex items-center justify-between gap-2 p-2 rounded-md bg-muted">
                    <div className="flex items-center gap-2">
                      <Users className="h-4 w-4" />
                      <div>
                        <p className="text-sm font-medium">Production</p>
                        <p className="text-xs text-muted-foreground">Unlock all capabilities</p>
                      </div>
                    </div>
                    <Button size="sm" variant="default" data-testid="button-upgrade">
                      Upgrade
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>
            
            <Button
              size="icon"
              disabled={disabled || (!message.trim() && attachments.length === 0)}
              onClick={handleSubmit}
              className="rounded-full shrink-0"
              data-testid="button-send-message"
            >
              {disabled ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
            </Button>
          </div>
        </div>
        
        <p className="text-xs text-center text-muted-foreground">
          AI-powered scenography for set design, architecture, and film visualization
        </p>
      </div>
    </div>
  );
}
