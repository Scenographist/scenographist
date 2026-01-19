import { useState, useRef, useEffect } from "react";
import { AudioLines, Paperclip, Square, Sparkles, ChevronDown } from "lucide-react";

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
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export default function VoicePage() {
  const [isRecording, setIsRecording] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [selectedModel, setSelectedModel] = useState("Auto");
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    if (typeof window !== "undefined" && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window)) {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      recognitionRef.current = new SpeechRecognition();
      recognitionRef.current.continuous = true;
      recognitionRef.current.interimResults = true;

      recognitionRef.current.onresult = (event: SpeechRecognitionEvent) => {
        let finalTranscript = "";
        let interimTranscript = "";

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcriptPart = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalTranscript += transcriptPart;
          } else {
            interimTranscript += transcriptPart;
          }
        }

        setTranscript((prev) => prev + finalTranscript + interimTranscript);
      };

      recognitionRef.current.onerror = (event: SpeechRecognitionErrorEvent) => {
        console.error("Speech recognition error:", event.error);
        setIsRecording(false);
      };

      recognitionRef.current.onend = () => {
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
          <p className="text-muted-foreground">
            Click the voice button below to start speaking. Your voice will be converted to text in real-time.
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

      <div className="p-4 border-t">
        <div className="max-w-3xl mx-auto">
          <div className="relative flex items-center gap-2 p-2 bg-muted/50 rounded-full border">
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 rounded-full"
              data-testid="button-attach-voice"
            >
              <Paperclip className="h-5 w-5 text-muted-foreground" />
            </Button>

            <Textarea
              placeholder="What do you want to know?"
              className="flex-1 min-h-[40px] max-h-[120px] resize-none border-0 bg-transparent focus-visible:ring-0 py-2 text-sm"
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              data-testid="textarea-voice-transcript"
            />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="gap-1 text-muted-foreground rounded-full" data-testid="dropdown-model-select">
                  <Sparkles className="h-4 w-4" />
                  {selectedModel}
                  <ChevronDown className="h-3 w-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {models.map((model) => (
                  <DropdownMenuItem
                    key={model}
                    onClick={() => setSelectedModel(model)}
                  >
                    {model}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              size="icon"
              className={`shrink-0 rounded-full ${isRecording ? "bg-destructive hover:bg-destructive/90" : "bg-primary hover:bg-primary/90"}`}
              onClick={toggleRecording}
              data-testid="button-voice-record"
            >
              {isRecording ? (
                <Square className="h-4 w-4 text-white" />
              ) : (
                <AudioLines className="h-4 w-4 text-primary-foreground" />
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
