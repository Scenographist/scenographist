import { useState, useRef, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { AudioLines, Square, Sparkles, ChevronDown, Check, Users, Send, Loader2 } from "lucide-react";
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
  const acceptingSpeech = useRef(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // Why speech isn't available, shown inline with the typed path (#155).
  const [micProblem, setMicProblem] = useState<string | null>(null);
  // Set once a recording ends normally, so the status says where the words went.
  const [stopped, setStopped] = useState(false);
  const sending = useRef(false);
  const offerTyping = (message: string) => {
    acceptingSpeech.current = false;
    setMicProblem(message);
    setIsRecording(false);
    textRef.current?.focus();
  };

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
    // Busy Send stays focusable (aria-disabled): a second press is ignored here.
    // isPending reaches the next render a tick late; the ref closes that window.
    if (!transcript.trim() || createProjectMutation.isPending || sending.current) return;
    sending.current = true;
    if (isRecording) {
      recognitionRef.current?.stop();
      setIsRecording(false);
    }
    createProjectMutation.mutate(undefined, { onSettled: () => { sending.current = false; } });
  };

  useEffect(() => {
    if (typeof window !== "undefined" && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window)) {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      recognitionRef.current = new SpeechRecognition();
      recognitionRef.current.continuous = true;
      recognitionRef.current.interimResults = true;

      recognitionRef.current.onresult = (event: SpeechRecognitionEvent) => {
        if (!acceptingSpeech.current) return;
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
        if (event.error === "not-allowed" || event.error === "service-not-allowed")
          offerTyping("Microphone access was refused. Type your brief below instead, or allow the microphone in your browser settings.");
        else if (event.error === "audio-capture")
          offerTyping("No microphone was found. Type your brief below instead.");
        else if (event.error !== "aborted" && event.error !== "no-speech")
          offerTyping("Speech input stopped. Type your brief below, or try the microphone again.");
        else setIsRecording(false);
      };

      recognitionRef.current.onend = () => {
        if (!acceptingSpeech.current) return;
        acceptingSpeech.current = false;
        // Clean up: set final transcript without trailing interim text
        setTranscript(finalTranscriptRef.current.trim());
        setIsRecording(false);
        setStopped(true);
      };
    }

    return () => {
      acceptingSpeech.current = false;
      if (recognitionRef.current) {
        recognitionRef.current.stop();
      }
    };
  }, []);

  const toggleRecording = () => {
    if (!recognitionRef.current) {
      offerTyping("Speech input isn't available in this browser. Type your brief below instead.");
      return;
    }

    if (isRecording) {
      recognitionRef.current.stop();
      setIsRecording(false);
      setStopped(true);
    } else {
      setTranscript("");
      finalTranscriptRef.current = "";
      setMicProblem(null);
      setStopped(false);
      acceptingSpeech.current = true;
      try {
        recognitionRef.current.start();
        if (acceptingSpeech.current) setIsRecording(true);
      } catch {
        offerTyping("Speech input could not start. Type your brief below instead.");
      }
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col h-full overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center p-4">
        <div className="text-center space-y-4 max-w-md my-auto shrink-0">
          <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center mx-auto">
            <AudioLines aria-hidden="true" className="h-8 w-8 text-primary" />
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
            <div aria-hidden="true" className="flex items-center justify-center gap-2 text-primary animate-pulse">
              <div className="w-2 h-2 rounded-full bg-destructive animate-pulse" />
              <span className="text-sm font-medium">Recording...</span>
            </div>
          )}
        </div>
      </div>

      <div className="shrink-0 p-4 border-t bg-background">
        <div className="max-w-3xl mx-auto space-y-3">
          {/* Voice help (#362): typed versus spoken input, an example, prerequisites. */}
          <div id="voice-help" className="text-xs text-muted-foreground space-y-1" data-testid="voice-help">
            <p>Type your brief, or choose Start voice input to dictate it: spoken words appear in the brief for you to edit, and nothing is sent until you choose Send.</p>
            <p>Example: “A raked thrust stage with a central stair and warm side light.”</p>
            <p>Dictation needs a browser with speech input and permission to use your microphone; typing always works.</p>
          </div>
          {/* One status region, always mounted, so a problem, starting and
              stopping are each announced (#155, #358). */}
          <div role="status" className="text-sm text-center text-muted-foreground" data-testid="voice-status">
            {micProblem ? <p data-testid="voice-mic-problem">{micProblem}</p>
              : isRecording ? <p>Recording. Choose Stop recording when you're done.</p>
              : stopped ? <p>Recording stopped. Your words are in the brief to edit before you send.</p> : null}
          </div>
          {/* On phones the text gets its own full-width row and the controls sit
              below it, rather than squeezing the brief to a sliver (#155). */}
          <div className="relative flex flex-wrap sm:flex-nowrap items-center justify-end gap-2 rounded-3xl border bg-background p-1.5 min-h-[44px]">
            <Textarea
              ref={textRef}
              placeholder="Describe the scene, or tap the microphone"
              aria-label="Scene brief"
              aria-describedby="voice-help"
              className="w-full sm:w-auto sm:flex-1 min-h-[44px] max-h-[200px] resize-none border-0 focus-visible:ring-0 p-2 py-1.5 text-base sm:text-sm bg-transparent"
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends from the software keyboard; Shift+Enter adds a line.
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (transcript.trim() && !createProjectMutation.isPending) handleSend();
                }
              }}
              enterKeyHint="send"
              rows={2}
              data-testid="textarea-voice-transcript"
            />

            <Popover open={tierPopoverOpen} onOpenChange={setTierPopoverOpen}>
              <PopoverTrigger asChild>
                <Button 
                  variant="outline" 
                  className="rounded-full h-10 px-3 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground" 
                  data-testid="button-tier-selector"
                >
                  <TierIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  <span className="capitalize">{selectedChatType}</span>
                  <ChevronDown aria-hidden="true" className="h-3 w-3" />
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
                    <Button asChild size="sm" variant="default" className="min-h-11 sm:min-h-8">
                      <Link href="/settings" data-testid="button-upgrade">See plans</Link>
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            <Button
              size="icon"
              className="shrink-0 rounded-full size-10 bg-primary hover:bg-primary/90 aria-disabled:opacity-50"
              aria-label="Send"
              aria-describedby="voice-send-reason"
              aria-disabled={createProjectMutation.isPending || undefined}
              onClick={handleSend}
              disabled={!transcript.trim()}
              data-testid="button-voice-send"
            >
              {createProjectMutation.isPending ? (
                <Loader2 aria-hidden="true" className="h-4 w-4 text-primary-foreground animate-spin" />
              ) : (
                <Send aria-hidden="true" className="h-4 w-4 text-primary-foreground" />
              )}
            </Button>

            <Button
              size="icon"
              aria-label={isRecording ? "Stop recording" : "Start voice input"}
              className={`shrink-0 rounded-full size-10 ${isRecording ? "bg-destructive hover:bg-destructive/90" : "bg-muted hover:bg-muted/90"}`}
              onClick={toggleRecording}
              data-testid="button-voice-record"
            >
              {isRecording ? (
                <Square aria-hidden="true" className="h-4 w-4 text-foreground" />
              ) : (
                <AudioLines aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
              )}
            </Button>
          </div>
          <p id="voice-send-reason" className="sr-only">
            {createProjectMutation.isPending ? "Creating the project from your brief." : transcript.trim() ? "Creates a project from this brief and opens it." : "Write or dictate a brief to send it."}
          </p>
          <p className="text-xs text-center text-muted-foreground">
            AI-powered scenography for set design, architecture, and film visualization
          </p>
        </div>
      </div>
    </div>
  );
}
