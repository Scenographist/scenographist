import { useState, useRef, useCallback } from "react";
import { Send, Paperclip, Image, Box, X, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import type { ChatType, FileAttachment } from "@shared/schema";
import { chatTypeInfo } from "@shared/schema";

interface ChatInputProps {
  chatType: ChatType;
  onSendMessage: (message: string, attachments?: FileAttachment[]) => void;
  disabled?: boolean;
}

export function ChatInput({ chatType, onSendMessage, disabled }: ChatInputProps) {
  const [message, setMessage] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [attachments, setAttachments] = useState<FileAttachment[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = () => {
    if (message.trim() || attachments.length > 0) {
      onSendMessage(message, attachments.length > 0 ? attachments : undefined);
      setMessage("");
      setAttachments([]);
    }
  };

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

  const handleFiles = (files: File[]) => {
    const newAttachments: FileAttachment[] = files.map((file) => ({
      id: `file-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: file.name,
      type: getFileType(file),
      size: file.size,
      url: URL.createObjectURL(file),
    }));
    setAttachments((prev) => [...prev, ...newAttachments]);
  };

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
  const cadEnabled = chatType !== "concept";

  return (
    <div
      className={`border-t p-4 ${isDragging ? "drop-zone-active" : ""}`}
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

      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-3">
          {attachments.map((attachment) => (
            <div
              key={attachment.id}
              className="flex items-center gap-2 bg-muted rounded-md px-3 py-1.5 text-sm"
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
                className="h-5 w-5"
                onClick={() => removeAttachment(attachment.id)}
              >
                <X className="h-3 w-3" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-3 items-end">
        <div className="flex-1 relative">
          <Textarea
            ref={textareaRef}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={`Describe your ${chatFeatures.name.toLowerCase()} design...`}
            className="min-h-[52px] max-h-32 resize-none pr-12"
            disabled={disabled}
            data-testid="textarea-chat-input"
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,.dxf,.dwg,.obj,.stl,.pdf"
            onChange={handleFileSelect}
            className="hidden"
          />
        </div>

        <div className="flex gap-2">
          <Button
            variant="outline"
            size="icon"
            onClick={() => fileInputRef.current?.click()}
            disabled={disabled}
            data-testid="button-attach-file"
          >
            <Paperclip className="h-4 w-4" />
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={disabled || (!message.trim() && attachments.length === 0)}
            data-testid="button-send-message"
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-2 mt-2 text-xs text-muted-foreground">
        <Badge variant="outline" className="text-xs">
          {chatFeatures.name}
        </Badge>
        {!cadEnabled && (
          <span>CAD export limited in Concept mode</span>
        )}
      </div>
    </div>
  );
}
