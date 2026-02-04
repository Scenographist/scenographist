import { useState, useRef, useEffect } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { AudioLines, Paperclip, Square, Sparkles, ChevronDown, Check, Users, Send, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { chatTypeInfo } from "@shared/schema";
import type { ChatType, Project } from "@shared/schema";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

declare global {
  interface Window {
    SpeechRecognition: any;
    webkitSpeechRecognition: any;
  }
}

interface SpeechRecognitionEvent {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent {
  error: string;
}

export default function VoicePage() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [isRecording, setIsRecording] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [selectedChatType, setSelectedChatType] = useState<ChatType>("concept");
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const recognitionRef = useRef<any>(null);
  const finalTranscriptRef = useRef<string>("");

  const chatTypeIcons: Record<ChatType, React.ComponentType<{ className?: string }>> = {
    concept: Sparkles,
    studio: Sparkles,
    production: Sparkles,
  };

  const TierIcon = chatTypeIcons[selectedChatType];
  const chatFeatures = chatTypeInfo[selectedChatType];

  const createProjectMutation = useMutation({
    mutationFn: async () => {
      const projectTitle = transcript.slice(0, 50) || "Voice Project";
      const response = await apiRequest("POST", "/api/projects", {
        title: projectTitle,
        category: "set-design",
        chatType: selectedChatType,
        designIntent: {
          styles: [],
          mood: "",
          colorPalette: "",
          budgetLevel: "medium",
        },
        spatialConstraints: {},
      });
      return response.json() as Promise<Project>;
    },
    onSuccess: async (project) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      
      if (transcript.trim()) {
        sessionStorage.setItem(`project_${project.id}_initial_prompt`, transcript);
      }
      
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

  const handleSend = () => {
    if (!transcript.trim()) return;
    if (isRecording) {
      recognitionRef.current?.stop();
      setIsRecording(false);
    }
    createProjectMutation.mutate();
  };

  useEffect(() => {
    if (typeof window !== "undefined" && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window)) {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      recognitionRef.current = new SpeechRecognition();
      recognitionRef.current.continuous = true;
      recognitionRef.current.interimResults = true;

      recognitionRef.current.onresult = (event: SpeechRecognitionEvent) => {
        let interimTranscript = "";

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcriptPart = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            // Append final results to the accumulated transcript
            finalTranscriptRef.current += transcriptPart + " ";
          } else {
            // Interim results replace each other (don't accumulate)
            interimTranscript += transcriptPart;
          }
        }

        // Display: accumulated finals + current interim
        setTranscript(finalTranscriptRef.current + interimTranscript);
      };

      recognitionRef.current.onerror = (event: SpeechRecognitionErrorEvent) => {
        console.error("Speech recognition error:", event.error);
        setIsRecording(false);
      };

      recognitionRef.current.onend = () => {
        // Clean up: set final transcript without trailing interim text
        setTranscript(finalTranscriptRef.current.trim());
        setIsRecording(false);
      };
    }

    return () => {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
      }
    };
  }, []);

  const toggleRecording = () => {
    if (!recognitionRef.current) {
      alert("Speech recognition is not supported in your browser.");
      return;
    }

    if (isRecording) {
      recognitionRef.current.stop();
      setIsRecording(false);
    } else {
      setTranscript("");
      finalTranscriptRef.current = "";
      recognitionRef.current.start();
      setIsRecording(true);
    }
  };

  const models = ["Auto", "GPT-4", "Claude", "Gemini"];

  return (
    <div className="flex-1 flex flex-col h-full">
      <div className="flex-1 flex flex-col items-center justify-center p-4">
        <div className="text-center space-y-4 max-w-md">
          <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center mx-auto">
            <AudioLines className="h-8 w-8 text-primary" />
          </div>
          <h1 className="text-2xl font-semibold">Voice Input</h1>
          <p className="text-muted-foreground italic">
            The stage is dark.<br />
            Your words are the first light.<br />
            Begin the scene whenever you're ready.
          </p>
          
          {transcript && (
            <div className="mt-6 p-4 bg-muted/50 rounded-2xl text-left max-h-48 overflow-y-auto">
              <p className="text-sm">{transcript}</p>
            </div>
          )}

          {isRecording && (
            <div className="flex items-center justify-center gap-2 text-primary animate-pulse">
              <div className="w-2 h-2 rounded-full bg-destructive animate-pulse" />
              <span className="text-sm font-medium">Recording...</span>
            </div>
          )}
        </div>
      </div>

      <div className="p-4 border-t bg-background">
        <div className="max-w-3xl mx-auto space-y-3">
          <div className="relative flex items-center gap-2 rounded-full border bg-background p-1.5 min-h-[44px]">
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 rounded-full"
              data-testid="button-attach-voice"
            >
              <Paperclip className="h-4 w-4 text-muted-foreground" />
            </Button>

            <Textarea
              placeholder="What do you want to know?"
              className="flex-1 min-h-[32px] max-h-[200px] resize-none border-0 focus-visible:ring-0 p-2 py-1.5 text-sm bg-transparent"
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              rows={1}
              data-testid="textarea-voice-transcript"
            />

            <Popover open={tierPopoverOpen} onOpenChange={setTierPopoverOpen}>
              <PopoverTrigger asChild>
                <Button 
                  variant="outline" 
                  className="rounded-full h-8 px-3 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground" 
                  data-testid="button-tier-selector"
                >
                  <TierIcon className="h-4 w-4 shrink-0" />
                  <span className="capitalize">{selectedChatType}</span>
                  <ChevronDown className="h-3 w-3" />
                </Button>
              </PopoverTrigger>
              <PopoverContent 
                align="center" 
                side="top"
                sideOffset={8}
                className="w-80 p-0"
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
                            selectedChatType === key ? "bg-accent" : ""
                          }`}
                          onClick={() => {
                            setSelectedChatType(key);
                            setTierPopoverOpen(false);
                          }}
                          data-testid={`option-tier-${key}`}
                        >
                          <Icon className="h-5 w-5 mt-0.5 shrink-0" />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-medium">{info.name}</span>
                              {selectedChatType === key && (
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
              className="shrink-0 rounded-full size-8 bg-primary hover:bg-primary/90"
              onClick={handleSend}
              disabled={!transcript.trim() || createProjectMutation.isPending}
              data-testid="button-voice-send"
            >
              {createProjectMutation.isPending ? (
                <Loader2 className="h-4 w-4 text-primary-foreground animate-spin" />
              ) : (
                <Send className="h-4 w-4 text-primary-foreground" />
              )}
            </Button>

            <Button
              size="icon"
              className={`shrink-0 rounded-full size-8 ${isRecording ? "bg-destructive hover:bg-destructive/90" : "bg-muted hover:bg-muted/90"}`}
              onClick={toggleRecording}
              data-testid="button-voice-record"
            >
              {isRecording ? (
                <Square className="h-4 w-4 text-foreground" />
              ) : (
                <AudioLines className="h-4 w-4 text-muted-foreground" />
              )}
            </Button>
          </div>
          <p className="text-xs text-center text-muted-foreground">
            AI-powered scenography for set design, architecture, and film visualization
          </p>
        </div>
      </div>
    </div>
  );
}
