import { useState, useRef, useEffect } from "react";
import { useRoute, Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Settings,
  FileText,
  Image,
  Box,
  RefreshCw,
  Clapperboard,
  Theater,
  Film,
  Home,
  Building2,
  Loader2,
  Settings2,
  Video,
  Cuboid,
  FileCode,
  Users,
  Send,
  Paperclip,
  Sparkles,
  Check,
  MoreHorizontal,
  Share,
  PanelLeft,
  Clock,
  Pencil,
  FileUp,
  PenTool,
  HardDrive,
  Cloud,
  FolderKanban,
  Pin,
  FolderInput,
  UserMinus,
  Trash2,
  ChevronRight,
  ChevronDown,
  X,
  Ruler,
  Layers,
  Sun,
  Camera,
  Palette,
  Brush,
  AudioLines,
  Square,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ChatMessage } from "@/components/chat/chat-message";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo, styleOptions, materialOptions, lightingOptions, cameraOptions, colorPaletteOptions, densityOptions } from "@shared/schema";
import { Download, Eye, Link as LinkIcon, Copy, Upload } from "lucide-react";
import type { Project, ProjectChat, ChatMessage as ChatMessageType, ProjectVersion, ProjectCategory, FileAttachment, ChatType, AIOutput, InsertChatMessage } from "@shared/schema";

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

const categoryIcons: Record<ProjectCategory, React.ComponentType<{ className?: string }>> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};

const chatTypeIcons: Record<ChatType, React.ComponentType<{ className?: string }>> = {
  concept: Sparkles,
  studio: Box,
  production: Users,
};

type GenerationMode = "image" | "video" | "3d" | "cad";

const generationModeIcons: Record<GenerationMode, React.ComponentType<{ className?: string }>> = {
  image: Image,
  video: Video,
  "3d": Cuboid,
  cad: FileCode,
};

import { useAppContext } from "@/App";

export default function ProjectDetail() {
  const [, params] = useRoute("/projects/:id");
  const projectId = params?.id;
  const { toast } = useToast();
  const { setHeaderActions } = useAppContext();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  
  const [resourcesSidebarOpen, setResourcesSidebarOpen] = useState(false);
  const [resourcesTab, setResourcesTab] = useState<"conversations" | "sources">("conversations");
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);
  const [tierPopoverOpen, setTierPopoverOpen] = useState(false);
  const [generationModes, setGenerationModes] = useState<GenerationMode[]>(["image"]);
  const [pendingAttachments, setPendingAttachments] = useState<FileAttachment[]>([]);
  
  // Lightbox state
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxItem, setLightboxItem] = useState<{ url: string; name: string; type: string } | null>(null);
  
  // Edit project state
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editInstructions, setEditInstructions] = useState("");
  
  // Share dialog state
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  
  // Selected parameters for prompt insertion
  const [selectedStyles, setSelectedStyles] = useState<string[]>([]);
  const [styleHierarchy, setStyleHierarchy] = useState<{ primary: string[]; secondary: string[]; atmospheric: string[]; excluded: string[] }>({ primary: [], secondary: [], atmospheric: [], excluded: [] });
  
  // Spatial Program
  const [spatialWidth, setSpatialWidth] = useState<string>("");
  const [spatialDepth, setSpatialDepth] = useState<string>("");
  const [spatialHeight, setSpatialHeight] = useState<string>("");
  const [spatialCapacity, setSpatialCapacity] = useState<string>("");
  const [spatialDensity, setSpatialDensity] = useState<string>("comfortable");
  
  // Material System
  const [primaryMaterials, setPrimaryMaterials] = useState<string[]>([]);
  const [secondaryMaterials, setSecondaryMaterials] = useState<string[]>([]);
  const [accentMaterials, setAccentMaterials] = useState<string[]>([]);
  const [sustainabilityMaterials, setSustainabilityMaterials] = useState<string[]>([]);
  
  // Lighting & Atmosphere
  const [lightingType, setLightingType] = useState<string>("");
  const [lightingIntensity, setLightingIntensity] = useState<string>("medium");
  const [lightingTime, setLightingTime] = useState<string>("");
  
  // Visualization & Camera
  const [cameraView, setCameraView] = useState<string>("");
  
  // Color & Mood
  const [colorDominant, setColorDominant] = useState<string>("");
  const [colorMood, setColorMood] = useState<string>("");
  
  // Project subcategory
  const [projectSubcategory, setProjectSubcategory] = useState<string>("");
  
  // Uploaded files for Resources
  const [uploadedFiles, setUploadedFiles] = useState<FileAttachment[]>([]);
  
  // Voice recording
  const [isRecording, setIsRecording] = useState(false);
  const recognitionRef = useRef<any>(null);
  const finalTranscriptRef = useRef<string>("");

  const { data: project, isLoading: projectLoading } = useQuery<Project>({
    queryKey: ["/api/projects", projectId],
    enabled: !!projectId,
  });

  const { data: projectChats = [], isLoading: chatsLoading } = useQuery<ProjectChat[]>({
    queryKey: ["/api/projects", projectId, "chats"],
    enabled: !!projectId,
  });

  const { data: messages = [], isLoading: messagesLoading } = useQuery<ChatMessageType[]>({
    queryKey: ["/api/chats", selectedChatId, "messages"],
    enabled: !!selectedChatId,
  });

  const { data: versions = [] } = useQuery<ProjectVersion[]>({
    queryKey: ["/api/projects", projectId, "versions"],
    enabled: !!projectId,
  });

  const createChatMutation = useMutation({
    mutationFn: async (title: string) => {
      const response = await apiRequest("POST", `/api/projects/${projectId}/chats`, { title });
      return response.json();
    },
    onSuccess: (newChat: ProjectChat) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "chats"] });
      setSelectedChatId(newChat.id);
    },
    onError: () => {
      setPendingMessage(null);
      toast({
        title: "Error",
        description: "Failed to create chat. Please try again.",
        variant: "destructive",
      });
    },
  });

  const sendMessageMutation = useMutation({
    mutationFn: async ({ content, attachments }: { content: string; attachments?: FileAttachment[] }) => {
      const response = await apiRequest("POST", `/api/chats/${selectedChatId}/messages`, {
        content,
        attachments,
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/chats", selectedChatId, "messages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "chats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      setMessage("");
      setPendingAttachments([]);
    },
    onError: (error: Error) => {
      toast({
        title: "Generation failed",
        description: error.message || "Failed to generate content. Please try again.",
        variant: "destructive",
      });
    },
  });

  const { data: stripeProducts } = useQuery<{ data: Array<{ id: string; name: string; prices: Array<{ id: string; unit_amount: number; currency: string; recurring: any }> }> }>({
    queryKey: ["/api/stripe/products"],
  });

  const checkoutMutation = useMutation({
    mutationFn: async (priceId: string) => {
      const response = await apiRequest("POST", "/api/stripe/checkout", { priceId });
      return response.json();
    },
    onSuccess: (data: { url: string }) => {
      if (data.url) {
        window.location.href = data.url;
      }
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to start checkout. Please try again.",
        variant: "destructive",
      });
    },
  });

  const updateProjectMutation = useMutation({
    mutationFn: async ({ title, instructions }: { title: string; instructions: string }) => {
      const response = await apiRequest("PATCH", `/api/projects/${projectId}`, { title, instructions });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      setEditDialogOpen(false);
      toast({ title: "Project updated", description: "Your changes have been saved." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update project.", variant: "destructive" });
    },
  });

  // Load uploaded files from localStorage on mount
  useEffect(() => {
    if (projectId) {
      const stored = localStorage.getItem(`project_${projectId}_uploaded_files`) || "[]";
      setUploadedFiles(JSON.parse(stored));
    }
  }, [projectId]);

  // Initialize edit form when project loads
  useEffect(() => {
    if (project) {
      setEditTitle(project.title);
      setEditInstructions(project.instructions || "");
      setSelectedStyles(project.designIntent?.styles || []);
    }
  }, [project]);


  useEffect(() => {
    if (projectChats.length > 0 && !selectedChatId) {
      setSelectedChatId(projectChats[0].id);
    }
  }, [projectChats, selectedChatId]);

  useEffect(() => {
    if (pendingMessage && selectedChatId && !createChatMutation.isPending) {
      sendMessageMutation.mutate({ content: pendingMessage });
      setPendingMessage(null);
    }
  }, [pendingMessage, selectedChatId, createChatMutation.isPending]);

  // Auto-send initial prompt from new project creation
  // State machine: "idle" -> "read" -> "creating_chat" -> "sending" -> "done"
  const [initialPromptState, setInitialPromptState] = useState<"idle" | "read" | "creating_chat" | "sending" | "done">("idle");
  const initialPromptRef = useRef<string | null>(null);
  
  // Step 1: Read initial prompt from sessionStorage on mount
  useEffect(() => {
    if (projectId && initialPromptState === "idle") {
      const stored = sessionStorage.getItem(`project_${projectId}_initial_prompt`);
      if (stored) {
        initialPromptRef.current = stored;
        sessionStorage.removeItem(`project_${projectId}_initial_prompt`);
        setInitialPromptState("read");
      } else {
        setInitialPromptState("done"); // No initial prompt, skip
      }
    }
  }, [projectId, initialPromptState]);
  
  // Step 2: Once project is loaded and we have a prompt, create chat if needed
  useEffect(() => {
    if (initialPromptState === "read" && project && !projectLoading && !chatsLoading) {
      if (selectedChatId) {
        // Chat exists, go directly to sending
        setInitialPromptState("sending");
      } else if (!createChatMutation.isPending) {
        // No chat, create one
        setInitialPromptState("creating_chat");
        createChatMutation.mutate("New Chat");
      }
    }
  }, [initialPromptState, project, projectLoading, chatsLoading, selectedChatId, createChatMutation.isPending]);
  
  // Step 3: After chat is created, transition to sending
  useEffect(() => {
    if (initialPromptState === "creating_chat" && selectedChatId && !createChatMutation.isPending) {
      setInitialPromptState("sending");
    }
  }, [initialPromptState, selectedChatId, createChatMutation.isPending]);
  
  // Step 4: Send the message when ready
  useEffect(() => {
    if (initialPromptState === "sending" && selectedChatId && initialPromptRef.current && !sendMessageMutation.isPending) {
      const prompt = initialPromptRef.current;
      initialPromptRef.current = null;
      sendMessageMutation.mutate({ content: prompt });
      setInitialPromptState("done");
    }
  }, [initialPromptState, selectedChatId, sendMessageMutation.isPending]);

  // Voice recording setup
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
            finalTranscriptRef.current += transcriptPart + " ";
          } else {
            interimTranscript += transcriptPart;
          }
        }

        setMessage(finalTranscriptRef.current + interimTranscript);
      };

      recognitionRef.current.onerror = (event: SpeechRecognitionErrorEvent) => {
        console.error("Speech recognition error:", event.error);
        setIsRecording(false);
      };

      recognitionRef.current.onend = () => {
        setMessage(finalTranscriptRef.current.trim());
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
      toast({
        title: "Not supported",
        description: "Speech recognition is not supported in your browser.",
        variant: "destructive",
      });
      return;
    }

    if (isRecording) {
      recognitionRef.current.stop();
      setIsRecording(false);
    } else {
      // Keep existing message as starting point, adding space if needed
      finalTranscriptRef.current = message.trim() ? message.trim() + " " : "";
      recognitionRef.current.start();
      setIsRecording(true);
    }
  };

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files) return;
    
    const maxSize = 50 * 1024 * 1024;
    const maxFiles = 10;
    
    for (let i = 0; i < Math.min(files.length, maxFiles - pendingAttachments.length); i++) {
      const file = files[i];
      
      if (file.size > maxSize) {
        toast({
          title: "File too large",
          description: `${file.name} exceeds the 50MB limit.`,
          variant: "destructive",
        });
        continue;
      }
      
      const reader = new FileReader();
      reader.onload = (e) => {
        const base64 = e.target?.result as string;
        const fileType = file.type.startsWith("image/") ? "image" as const : 
                        file.name.endsWith(".dxf") || file.name.endsWith(".dwg") || file.name.endsWith(".stl") ? "cad" as const : 
                        file.type === "application/pdf" ? "pdf" as const : "other" as const;
        
        const newAttachment: FileAttachment = {
          id: `file-${Date.now()}-${i}`,
          name: file.name,
          type: fileType,
          size: file.size,
          url: base64,
        };
        
        setPendingAttachments(prev => [...prev, newAttachment]);
        
        // Also add to uploaded files for Resources section
        setUploadedFiles(prev => {
          const updated = [...prev, newAttachment];
          localStorage.setItem(`project_${projectId}_uploaded_files`, JSON.stringify(updated));
          return updated;
        });
      };
      reader.readAsDataURL(file);
    }
    
    if (event.target) {
      event.target.value = "";
    }
  };
  
  const openLightbox = (item: { url: string; name: string; type: string }) => {
    setLightboxItem(item);
    setLightboxOpen(true);
  };
  
  const handleDownload = (url: string, name: string) => {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
  };
  
  const handleShare = () => {
    const shareUrl = window.location.href;
    navigator.clipboard.writeText(shareUrl);
    toast({ title: "Link copied", description: "Project link copied to clipboard." });
    setShareDialogOpen(false);
  };
  
  // Animate mutation - calls /api/animate for image-to-video
  const animateMutation = useMutation({
    mutationFn: async (data: { imageBase64: string; animationDescription: string }) => {
      const response = await apiRequest("POST", "/api/animate", {
        imageBase64: data.imageBase64,
        animationDescription: data.animationDescription,
        duration: 5,
        fps: 24,
      });
      return response.json();
    },
    onSuccess: async (result) => {
      if (result.success && result.result?.base64) {
        const videoOutput: AIOutput = {
          id: `video-${Date.now()}`,
          type: "video",
          url: result.result.base64,
          prompt: result.result.refinedPrompt || "Animated version",
          format: "mp4",
        };
        
        const chatId = selectedChatId || projectChats?.[0]?.id;
        if (!chatId) {
          toast({ title: "No chat available", description: "Please start a conversation first.", variant: "destructive" });
          return;
        }
        
        const aiMessage: InsertChatMessage = {
          projectId: projectId || "",
          chatId: chatId,
          role: "assistant",
          content: "Here's your animated video:",
          outputs: [videoOutput],
        };
        
        await apiRequest("POST", `/api/chats/${chatId}/messages`, aiMessage);
        queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "chats"] });
        queryClient.invalidateQueries({ queryKey: ["/api/chats", chatId, "messages"] });
        
        toast({ title: "Animation complete!", description: "Your video has been generated." });
      } else {
        toast({ 
          title: "Animation failed", 
          description: result.error || "Could not create animation. The service may be temporarily unavailable.",
          variant: "destructive"
        });
      }
    },
    onError: (error: Error) => {
      toast({ 
        title: "Animation error", 
        description: error.message || "Failed to create animation",
        variant: "destructive"
      });
    },
  });

  // Iterate mutation - calls /api/iterate for design refinement
  const iterateMutation = useMutation({
    mutationFn: async (data: { basePrompt: string; changes: string }) => {
      const response = await apiRequest("POST", "/api/iterate", {
        projectId: projectId || "",
        basePrompt: data.basePrompt,
        changes: data.changes,
        mode: "Image",
        category: project?.category || "set-design",
        styles: selectedStyles,
        budgetLevel: "Medium",
      });
      return response.json();
    },
    onSuccess: async (result) => {
      if (result.success && result.result) {
        const imageOutput: AIOutput = {
          id: `image-${Date.now()}`,
          type: "image",
          url: result.result.base64 || result.result.url,
          prompt: result.result.refinedPrompt || "Iterated design",
          resolution: "1024x1024",
          format: "png",
        };
        
        const chatId = selectedChatId || projectChats?.[0]?.id;
        if (!chatId) {
          toast({ title: "No chat available", description: "Please start a conversation first.", variant: "destructive" });
          return;
        }
        
        const aiMessage: InsertChatMessage = {
          projectId: projectId || "",
          chatId: chatId,
          role: "assistant",
          content: "Here's your refined design iteration:",
          outputs: [imageOutput],
        };
        
        await apiRequest("POST", `/api/chats/${chatId}/messages`, aiMessage);
        queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "chats"] });
        queryClient.invalidateQueries({ queryKey: ["/api/chats", chatId, "messages"] });
        
        toast({ title: "Iteration complete!", description: "Your refined design has been generated." });
      } else {
        toast({ 
          title: "Iteration failed", 
          description: result.error || "Could not iterate design",
          variant: "destructive"
        });
      }
    },
    onError: (error: Error) => {
      toast({ 
        title: "Iteration error", 
        description: error.message || "Failed to iterate design",
        variant: "destructive"
      });
    },
  });

  // Action handlers for AI outputs
  const handleAnimateOutput = async (output: { prompt: string; url: string }) => {
    toast({ title: "Starting animation...", description: "Converting your image to video. This may take a moment." });
    animateMutation.mutate({
      imageBase64: output.url,
      animationDescription: `Animate this scene: ${output.prompt}. Add subtle camera movement and atmospheric motion.`,
    });
  };
  
  const handleReiterateOutput = (output: { prompt: string }) => {
    const changes = prompt("What changes would you like to make to this design?", "Add more detail and refine the composition");
    if (changes) {
      toast({ title: "Iterating design...", description: "Generating a refined version with your changes." });
      iterateMutation.mutate({
        basePrompt: output.prompt,
        changes: changes,
      });
    }
  };
  
  const handleCreateCADOutput = (output: { prompt: string }) => {
    const cadPrompt = `Create a CAD model based on: ${output.prompt}`;
    setMessage(cadPrompt);
    toast({ title: "Ready to create CAD", description: "Click send to generate a CAD version." });
  };
  
  const toggleStyle = (style: string) => {
    setSelectedStyles(prev => 
      prev.includes(style) ? prev.filter(s => s !== style) : [...prev, style]
    );
  };
  
  const insertParametersToPrompt = () => {
    const blocks: string[] = [];
    
    // Spatial Program
    const hasSpatial = spatialWidth || spatialDepth || spatialHeight || spatialCapacity;
    if (hasSpatial) {
      const spatialLines = ["Spatial Program:"];
      if (spatialWidth) spatialLines.push(`  Width: ${spatialWidth}m`);
      if (spatialDepth) spatialLines.push(`  Depth: ${spatialDepth}m`);
      if (spatialHeight) spatialLines.push(`  Height: ${spatialHeight}m`);
      if (spatialCapacity) spatialLines.push(`  Capacity: ~${spatialCapacity} people`);
      if (spatialDensity) spatialLines.push(`  Density: ${spatialDensity}`);
      blocks.push(spatialLines.join("\n"));
    }
    
    // Material System
    const hasMaterials = primaryMaterials.length || secondaryMaterials.length || accentMaterials.length || sustainabilityMaterials.length;
    if (hasMaterials) {
      const materialLines = ["Material System:"];
      if (primaryMaterials.length) materialLines.push(`  Primary: ${primaryMaterials.join(", ")}`);
      if (secondaryMaterials.length) materialLines.push(`  Secondary: ${secondaryMaterials.join(", ")}`);
      if (accentMaterials.length) materialLines.push(`  Accents: ${accentMaterials.join(", ")}`);
      if (sustainabilityMaterials.length) materialLines.push(`  Sustainability: ${sustainabilityMaterials.join(", ")}`);
      blocks.push(materialLines.join("\n"));
    }
    
    // Lighting & Atmosphere
    const hasLighting = lightingType || lightingTime;
    if (hasLighting) {
      const lightLines = ["Lighting:"];
      if (lightingType) lightLines.push(`  Type: ${lightingType}`);
      if (lightingIntensity) lightLines.push(`  Intensity: ${lightingIntensity}`);
      if (lightingTime) lightLines.push(`  Time: ${lightingTime}`);
      blocks.push(lightLines.join("\n"));
    }
    
    // Visualization & Camera
    if (cameraView) {
      blocks.push(`Visualization:\n  Camera: ${cameraView}`);
    }
    
    // Color & Mood
    const hasColor = colorDominant || colorMood;
    if (hasColor) {
      const colorLines = ["Color Palette:"];
      if (colorDominant) colorLines.push(`  Dominant: ${colorDominant}`);
      if (colorMood) colorLines.push(`  Mood: ${colorMood}`);
      blocks.push(colorLines.join("\n"));
    }
    
    // Design Style (hierarchical)
    const hasStyles = styleHierarchy.primary.length || styleHierarchy.secondary.length || styleHierarchy.atmospheric.length || styleHierarchy.excluded.length;
    if (hasStyles) {
      const styleLines = ["Design Style:"];
      if (styleHierarchy.primary.length) styleLines.push(`  Primary: ${styleHierarchy.primary.join(", ")}`);
      if (styleHierarchy.secondary.length) styleLines.push(`  Secondary: ${styleHierarchy.secondary.join(", ")}`);
      if (styleHierarchy.atmospheric.length) styleLines.push(`  Atmospheric: ${styleHierarchy.atmospheric.join(", ")}`);
      if (styleHierarchy.excluded.length) styleLines.push(`  Excluded: ${styleHierarchy.excluded.join(", ")}`);
      blocks.push(styleLines.join("\n"));
    }
    
    // Category/Domain
    if (project?.category || projectSubcategory) {
      const catLines = ["Project Category:"];
      if (project?.category) catLines.push(`  Domain: ${categoryInfo[project.category]?.name || project.category}`);
      if (projectSubcategory) catLines.push(`  Subcategory: ${projectSubcategory}`);
      blocks.push(catLines.join("\n"));
    }
    
    // Output modes
    if (generationModes.length) {
      const modeText = generationModes.map(m => m === "3d" ? "3D" : m === "cad" ? "CAD" : m.charAt(0).toUpperCase() + m.slice(1)).join(", ");
      blocks.push(`Outputs Required:\n  ${modeText}`);
    }
    
    if (blocks.length === 0) {
      toast({ title: "No parameters", description: "Select some parameters first.", variant: "destructive" });
      return;
    }
    
    const paramText = blocks.join("\n\n") + "\n\n";
    setMessage(prev => paramText + prev);
    toast({ title: "Parameters inserted", description: "Structured parameters added to your prompt." });
  };
  
  const removeAttachment = (id: string) => {
    setPendingAttachments(prev => prev.filter(a => a.id !== id));
  };

  const handleSubmit = () => {
    if (!message.trim() && pendingAttachments.length === 0) return;
    
    if (!selectedChatId) {
      setPendingMessage(message);
      createChatMutation.mutate("New Chat");
      return;
    }
    
    sendMessageMutation.mutate({ 
      content: message,
      attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const toggleGenerationMode = (mode: GenerationMode) => {
    setGenerationModes(prev => 
      prev.includes(mode) ? prev.filter(m => m !== mode) : [...prev, mode]
    );
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "Now";
    if (diffMins < 60) return `${diffMins} minutes ago`;
    if (diffHours < 24) return `${diffHours} hours ago`;
    if (diffDays < 7) return `${diffDays} days ago`;
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const allOutputs = messages
    .filter((m) => m.outputs && m.outputs.length > 0)
    .flatMap((m) => m.outputs!);

  useEffect(() => {
    if (project) {
      setHeaderActions({
        title: project.title,
        onTitleClick: () => setResourcesSidebarOpen(prev => !prev),
        rightElement: (
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" data-testid="button-more-options">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-pin">
                  <Pin className="h-4 w-4" />
                  <span>Pin</span>
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="gap-3 cursor-pointer" data-testid="menu-move-to-project">
                    <FolderInput className="h-4 w-4" />
                    <span>Move to Project</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem className="cursor-pointer" data-testid="menu-move-project-1">Hamlet Stage Design</DropdownMenuItem>
                    <DropdownMenuItem className="cursor-pointer" data-testid="menu-move-project-2">Sci-Fi Film Set</DropdownMenuItem>
                    <DropdownMenuItem className="cursor-pointer" data-testid="menu-move-project-3">Modern Loft Interior</DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-unshare">
                  <UserMinus className="h-4 w-4" />
                  <span>Unshare Chat</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="gap-3 cursor-pointer text-destructive" data-testid="menu-delete">
                  <Trash2 className="h-4 w-4" />
                  <span>Delete Chat</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button 
              size="sm" 
              className="gap-2 rounded-full" 
              data-testid="button-share"
              onClick={() => setShareDialogOpen(true)}
            >
              <Share className="h-4 w-4" />
              Share
            </Button>
          </div>
        )
      });
    }
    return () => setHeaderActions({});
  }, [project, setHeaderActions, resourcesSidebarOpen]);

  if (projectLoading) {
    return (
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="border-b px-4 py-3 flex items-center gap-4">
          <Skeleton className="h-8 w-8 rounded" />
          <Skeleton className="h-8 w-48" />
        </div>
        <div className="flex-1 p-4">
          <div className="space-y-4 max-w-3xl mx-auto">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 w-full" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8">
        <h2 className="text-xl font-semibold mb-2">Project not found</h2>
        <p className="text-muted-foreground mb-4">
          The project you're looking for doesn't exist.
        </p>
        <Link href="/projects">
          <Button data-testid="button-back-to-projects">Back to Projects</Button>
        </Link>
      </div>
    );
  }

  const chatInfo = chatTypeInfo[project.chatType];
  const TierIcon = chatTypeIcons[project.chatType];

  return (
    <div className="flex-1 flex overflow-hidden">
      {resourcesSidebarOpen && (
        <div className="w-72 border-r flex flex-col shrink-0 bg-background">
          <div className="p-3 border-b flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Settings className="h-4 w-4 text-muted-foreground" />
              <span className="text-sm font-medium">Instructions</span>
            </div>
            <Button 
              variant="ghost" 
              size="icon" 
              data-testid="button-edit-instructions"
              onClick={() => setEditDialogOpen(true)}
            >
              <Pencil className="h-4 w-4" />
            </Button>
          </div>
          <div className="px-3 py-2 text-sm text-muted-foreground">
            Set up instructions for AI in this project
          </div>
          
          <div className="border-b">
            <div className="flex">
              <Button
                variant="ghost"
                className={`flex-1 rounded-none border-b-2 ${
                  resourcesTab === "conversations" 
                    ? "border-foreground" 
                    : "border-transparent text-muted-foreground"
                }`}
                onClick={() => setResourcesTab("conversations")}
                data-testid="tab-conversations"
              >
                Conversations
              </Button>
              <Button
                variant="ghost"
                className={`flex-1 rounded-none border-b-2 ${
                  resourcesTab === "sources" 
                    ? "border-foreground" 
                    : "border-transparent text-muted-foreground"
                }`}
                onClick={() => setResourcesTab("sources")}
                data-testid="tab-resources"
              >
                Resources
              </Button>
            </div>
          </div>
          
          <ScrollArea className="flex-1">
            {resourcesTab === "conversations" ? (
              <div className="p-2 space-y-1">
                {chatsLoading ? (
                  <div className="space-y-2 p-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : projectChats.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground text-sm">
                    <p>No conversations yet</p>
                  </div>
                ) : (
                  projectChats.map((chat) => (
                    <Button
                      key={chat.id}
                      variant={selectedChatId === chat.id ? "secondary" : "ghost"}
                      size="sm"
                      className="w-full justify-between"
                      onClick={() => setSelectedChatId(chat.id)}
                      data-testid={`chat-item-${chat.id}`}
                    >
                      <span className="truncate font-medium">{chat.title}</span>
                      <span className="text-xs text-muted-foreground shrink-0 ml-2">
                        {formatDate(chat.updatedAt)}
                      </span>
                    </Button>
                  ))
                )}
              </div>
            ) : (
              <div className="p-4 space-y-4">
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">AI Outputs</h4>
                  {allOutputs.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No outputs generated yet</p>
                  ) : (
                    <div className="space-y-1">
                      {allOutputs.map((output) => {
                        const getIcon = () => {
                          if (output.type === "image") return Image;
                          if (output.type === "video") return Video;
                          if (output.type === "cad") return FileCode;
                          return Cuboid;
                        };
                        const Icon = getIcon();
                        const getExtension = () => {
                          if (output.type === "image") return "png";
                          if (output.type === "video") return "mp4";
                          if (output.type === "cad") return output.format || "stl";
                          return "obj";
                        };
                        const fileName = `${output.prompt?.slice(0, 20) || output.type}-${output.id.slice(0, 6)}.${getExtension()}`;
                        
                        return (
                          <div 
                            key={output.id}
                            className="group flex items-center gap-2 px-2 py-1.5 rounded-md hover-elevate cursor-pointer min-w-0"
                            data-testid={`output-item-${output.id}`}
                            onClick={() => output.url && openLightbox({ url: output.url, name: fileName, type: output.type })}
                          >
                            <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
                            <span className="flex-1 text-sm truncate min-w-0">{fileName}</span>
                            {output.url && (
                              <Button 
                                size="icon" 
                                variant="ghost"
                                className="h-6 w-6 shrink-0"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDownload(output.url, fileName);
                                }}
                                data-testid={`output-download-${output.id}`}
                              >
                                <Download className="h-3 w-3" />
                              </Button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                
                <Separator />
                
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Human Outputs</h4>
                  {(() => {
                    const stored = localStorage.getItem(`project_${projectId}_human_outputs`) || sessionStorage.getItem(`project_${projectId}_human_outputs`) || "[]";
                    const humanOutputs = JSON.parse(stored) as Array<{ id: string; name: string; type: string; url: string }>;
                    if (humanOutputs.length === 0) {
                      return <p className="text-sm text-muted-foreground">No sketches yet</p>;
                    }
                    return (
                      <div className="space-y-1">
                        {humanOutputs.map((output) => (
                          <div 
                            key={output.id}
                            className="group flex items-center gap-2 px-2 py-1.5 rounded-md hover-elevate cursor-pointer min-w-0"
                            data-testid={`human-output-${output.id}`}
                            onClick={() => output.url && openLightbox({ url: output.url, name: output.name, type: output.type })}
                          >
                            <PenTool className="h-4 w-4 text-muted-foreground shrink-0" />
                            <span className="flex-1 text-sm truncate min-w-0">{output.name}</span>
                            {output.url && (
                              <Button 
                                size="icon" 
                                variant="ghost"
                                className="h-6 w-6 shrink-0"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDownload(output.url, output.name);
                                }}
                              >
                                <Download className="h-3 w-3" />
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
                
                <Separator />
                
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Uploaded Files</h4>
                  {uploadedFiles.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No files uploaded</p>
                  ) : (
                    <div className="space-y-1">
                      {uploadedFiles.map((file) => (
                        <div 
                          key={file.id}
                          className="group flex items-center gap-2 px-2 py-1.5 rounded-md hover-elevate cursor-pointer min-w-0"
                          data-testid={`uploaded-file-${file.id}`}
                          onClick={() => file.url && openLightbox({ url: file.url, name: file.name, type: file.type })}
                        >
                          <Upload className="h-4 w-4 text-muted-foreground shrink-0" />
                          <span className="flex-1 text-sm truncate min-w-0">{file.name}</span>
                          {file.url && (
                            <Button 
                              size="icon" 
                              variant="ghost"
                              className="h-6 w-6 shrink-0"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDownload(file.url, file.name);
                              }}
                            >
                              <Download className="h-3 w-3" />
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                
                <Separator />
                
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">CAD Files</h4>
                  {project.chatType === "concept" ? (
                    <p className="text-sm text-muted-foreground">Upgrade to Studio for CAD</p>
                  ) : (
                    <div className="space-y-1">
                      <Button 
                        variant="ghost" 
                        size="sm"
                        className="w-full justify-start gap-2"
                        data-testid="cad-file-dxf"
                      >
                        <FileText className="h-4 w-4" />
                        <span className="text-sm">stage-model.dxf</span>
                      </Button>
                      <Button 
                        variant="ghost" 
                        size="sm"
                        className="w-full justify-start gap-2"
                        data-testid="cad-file-obj"
                      >
                        <Box className="h-4 w-4" />
                        <span className="text-sm">stage-model.obj</span>
                      </Button>
                    </div>
                  )}
                </div>
                
                <Separator />
                
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Versions</h4>
                  {versions.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No versions saved</p>
                  ) : (
                    <div className="space-y-1">
                      {versions.map((version) => (
                        <Button 
                          key={version.id} 
                          variant="ghost" 
                          size="sm"
                          className="w-full justify-start gap-2"
                          data-testid={`version-item-${version.id}`}
                        >
                          <RefreshCw className="h-4 w-4" />
                          <span className="text-sm">v{version.version}</span>
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </ScrollArea>
        </div>
      )}
      
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="flex-1 flex flex-col overflow-hidden">
          {messages.length > 0 && selectedChatId ? (
            <ScrollArea className="flex-1 p-4">
              <div className="space-y-6 max-w-3xl mx-auto">
                {messagesLoading ? (
                  <div className="space-y-4">
                    <Skeleton className="h-20 w-full" />
                    <Skeleton className="h-32 w-full" />
                  </div>
                ) : (
                  <>
                    {messages.map((msg) => (
                      <ChatMessage 
                        key={msg.id} 
                        message={msg} 
                        layout="standard"
                        onAnimate={handleAnimateOutput}
                        onReiterate={handleReiterateOutput}
                        onCreateCAD={handleCreateCADOutput}
                      />
                    ))}
                    {sendMessageMutation.isPending && (
                      <div className="flex gap-4">
                        <div className="h-8 w-8 shrink-0 rounded-full bg-accent/20 flex items-center justify-center">
                          <Sparkles className="h-4 w-4 text-accent" />
                        </div>
                        <div className="flex flex-col gap-2 max-w-[80%]">
                          <div className="rounded-lg px-4 py-3 bg-card border">
                            <div className="flex items-center gap-2">
                              <Loader2 className="h-4 w-4 animate-spin text-primary" />
                              <span className="text-sm text-muted-foreground">Generating your vision...</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </ScrollArea>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6">
              <div className="max-w-2xl w-full text-center space-y-6">
                <div className="space-y-2">
                  <h1 className="text-3xl font-semibold tracking-tight">{project.title}</h1>
                  <p className="text-muted-foreground whitespace-pre-line">
                    The first mark on the infinite black canvas…{"\n"}
                    is yours.{"\n"}
                    What form shall emerge from the silence?
                  </p>
                </div>
                
                <div className="space-y-3">
                  <div className="flex flex-wrap justify-center gap-2">
                    {(Object.entries(generationModeIcons) as [GenerationMode, React.ComponentType<{ className?: string }>][]).map(([mode, Icon]) => (
                      <Button
                        key={mode}
                        variant={generationModes.includes(mode) ? "default" : "outline"}
                        className="rounded-full gap-1.5"
                        onClick={() => toggleGenerationMode(mode)}
                        data-testid={`button-mode-${mode}`}
                      >
                        <Icon className="h-4 w-4" />
                        <span className="capitalize">{mode === "3d" ? "3D" : mode === "cad" ? "CAD" : mode}</span>
                      </Button>
                    ))}
                  </div>
                  
                  <div className="flex flex-wrap justify-center gap-2">
                    {(Object.entries(categoryInfo) as [ProjectCategory, { name: string }][]).map(([key, info]) => {
                      const Icon = categoryIcons[key];
                      return (
                        <Badge
                          key={key}
                          variant={project.category === key ? "default" : "outline"}
                          className="cursor-pointer gap-1.5 rounded-full"
                          data-testid={`badge-category-${key}`}
                        >
                          <Icon className="h-3 w-3" />
                          {info.name}
                        </Badge>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}
          
          <div className="bg-background p-4 pt-0">
            <input
              type="file"
              ref={fileInputRef}
              className="hidden"
              multiple
              accept="image/*,.pdf,.dxf,.dwg,.stl,.obj,.step"
              onChange={handleFileUpload}
              data-testid="input-file-upload"
            />
            <div className="max-w-3xl mx-auto">
              {pendingAttachments.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2 px-4">
                  {pendingAttachments.map((attachment) => (
                    <div 
                      key={attachment.id}
                      className="flex items-center gap-2 bg-muted rounded-full px-3 py-1.5 text-sm"
                      data-testid={`pending-attachment-${attachment.id}`}
                    >
                      {attachment.type === "image" ? (
                        <div className="h-6 w-6 rounded overflow-hidden shrink-0">
                          <img src={attachment.url} alt={attachment.name} className="w-full h-full object-cover" />
                        </div>
                      ) : (
                        <FileText className="h-4 w-4 shrink-0" />
                      )}
                      <span className="truncate max-w-[120px]">{attachment.name}</span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-5 w-5 shrink-0"
                        onClick={() => removeAttachment(attachment.id)}
                        data-testid={`remove-attachment-${attachment.id}`}
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-3">
                <div className="relative flex-1 flex items-center gap-2 rounded-full border bg-background px-4 py-1.5 min-h-[52px]">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="shrink-0 rounded-full h-8 w-8 hover:bg-muted"
                        data-testid="button-attach"
                      >
                        <Paperclip className="h-4 w-5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-64 p-2">
                      <DropdownMenuItem 
                        className="gap-3 cursor-pointer" 
                        data-testid="menu-upload-file"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <FileUp className="h-4 w-4" />
                        <span>Upload a file</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-draw-sketch">
                        <PenTool className="h-4 w-4" />
                        <span>Draw a sketch</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-google-drive">
                        <HardDrive className="h-4 w-4" />
                        <span>Connect Google Drive</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem className="gap-3 cursor-pointer" data-testid="menu-onedrive">
                        <Cloud className="h-4 w-4" />
                        <span>Connect Microsoft OneDrive</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger className="gap-3 cursor-pointer" data-testid="menu-recent">
                          <Clock className="h-4 w-4" />
                          <span>Recent</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                          <DropdownMenuItem className="cursor-pointer" data-testid="menu-recent-1">Recent Project 1</DropdownMenuItem>
                          <DropdownMenuItem className="cursor-pointer" data-testid="menu-recent-2">Recent Project 2</DropdownMenuItem>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger className="gap-3 cursor-pointer" data-testid="menu-projects">
                          <FolderKanban className="h-4 w-4" />
                          <span>Projects</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                          <DropdownMenuItem className="cursor-pointer" data-testid="menu-all-projects">All Projects</DropdownMenuItem>
                          <DropdownMenuItem className="cursor-pointer" data-testid="menu-shared">Shared with me</DropdownMenuItem>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  
                  <Textarea
                    ref={textareaRef}
                    placeholder="Describe your vision..."
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    onKeyDown={handleKeyDown}
                    className="resize-none border-0 focus-visible:ring-0 focus-visible:ring-offset-0 text-sm font-mono flex-1 bg-transparent py-2.5 min-h-[40px] shadow-none"
                    rows={1}
                    data-testid="textarea-message"
                  />
                  
                  <div className="flex items-center gap-2 shrink-0">
                    <Popover open={tierPopoverOpen} onOpenChange={setTierPopoverOpen}>
                      <PopoverTrigger asChild>
                        <Button 
                          variant="outline" 
                          size="sm"
                          className="rounded-full flex items-center justify-center gap-1.5 h-9 px-4 border-muted-foreground/20 hover:bg-muted"
                          data-testid="button-tier-selector"
                        >
                          <TierIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="capitalize hidden sm:inline text-xs font-semibold">{project.chatType}</span>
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
                                <Button
                                  key={key}
                                  variant={project.chatType === key ? "secondary" : "ghost"}
                                  className="w-full justify-start gap-3"
                                  data-testid={`option-tier-${key}`}
                                >
                                  <Icon className="h-4 w-4 shrink-0" />
                                  <span className="font-medium">{info.name}</span>
                                  {project.chatType === key && (
                                    <Check className="h-4 w-4 text-primary ml-auto" />
                                  )}
                                </Button>
                              );
                            }
                          )}
                        </div>
                        <Separator />
                        <div className="p-3">
                          <div className="flex items-center justify-between p-2 rounded-md bg-muted">
                            <div className="flex items-center gap-2">
                              <Users className="h-4 w-4" />
                              <div>
                                <p className="text-sm font-medium">Production</p>
                                <p className="text-xs text-muted-foreground">Unlock all capabilities</p>
                              </div>
                            </div>
                            <Button 
                              size="sm" 
                              variant="default" 
                              data-testid="button-upgrade"
                              disabled={checkoutMutation.isPending}
                              onClick={() => {
                                const productionProduct = stripeProducts?.data?.find(p => p.name?.toLowerCase().includes('production'));
                                const priceId = productionProduct?.prices?.[0]?.id || stripeProducts?.data?.[0]?.prices?.[0]?.id;
                                if (priceId) {
                                  checkoutMutation.mutate(priceId);
                                } else {
                                  toast({
                                    title: "No subscription plans available",
                                    description: "Please configure subscription products in Stripe.",
                                    variant: "destructive",
                                  });
                                }
                              }}
                            >
                              {checkoutMutation.isPending ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                "Upgrade"
                              )}
                            </Button>
                          </div>
                        </div>
                      </PopoverContent>
                    </Popover>
                    
                    <Button
                      size="icon"
                      disabled={!message.trim() || sendMessageMutation.isPending}
                      onClick={handleSubmit}
                      className="rounded-full shrink-0 h-8 w-8 bg-accent/20 text-accent hover:bg-accent/30 border-0"
                      data-testid="button-send"
                    >
                      {sendMessageMutation.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4" />
                      )}
                    </Button>
                    
                    <Button
                      size="icon"
                      onClick={toggleRecording}
                      className={`rounded-full shrink-0 h-8 w-8 ${isRecording ? "bg-destructive hover:bg-destructive/90 text-destructive-foreground" : "bg-muted hover:bg-muted/90 text-muted-foreground"}`}
                      data-testid="button-voice-record"
                    >
                      {isRecording ? (
                        <Square className="h-4 w-4" />
                      ) : (
                        <AudioLines className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>
                
                <Sheet>
                  <SheetTrigger asChild>
                    <Button 
                      variant="outline" 
                      size="icon" 
                      className="rounded-full shrink-0 h-10 w-10 border-muted-foreground/20 hover:bg-muted"
                      data-testid="button-parameters"
                    >
                      <Settings2 className="h-5 w-5" />
                    </Button>
                  </SheetTrigger>
                  <SheetContent className="w-80 sm:w-96">
                    <SheetHeader>
                      <SheetTitle className="flex items-center gap-2">
                        <Settings2 className="h-5 w-5" />
                        Parameters
                      </SheetTitle>
                    </SheetHeader>
                    <ScrollArea className="h-[calc(100vh-160px)] pr-4">
                      <div className="space-y-2 py-4">
                        {/* Output Modes */}
                        <Collapsible defaultOpen className="border rounded-md">
                          <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-outputs">
                            <div className="flex items-center gap-2">
                              <Cuboid className="h-4 w-4 text-primary" />
                              <span className="font-medium text-sm">Outputs Required</span>
                            </div>
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-3 pb-3">
                            <div className="grid grid-cols-2 gap-2">
                              {(Object.entries(generationModeIcons) as [GenerationMode, React.ComponentType<{ className?: string }>][]).map(([mode, Icon]) => (
                                <Button
                                  key={mode}
                                  variant={generationModes.includes(mode) ? "default" : "outline"}
                                  size="sm"
                                  className="justify-start gap-2"
                                  onClick={() => toggleGenerationMode(mode)}
                                  data-testid={`param-mode-${mode}`}
                                >
                                  <Icon className="h-4 w-4" />
                                  <span className="capitalize">{mode === "3d" ? "3D" : mode === "cad" ? "CAD" : mode}</span>
                                </Button>
                              ))}
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                        
                        {/* Spatial Program */}
                        <Collapsible className="border rounded-md">
                          <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-spatial">
                            <div className="flex items-center gap-2">
                              <Ruler className="h-4 w-4 text-primary" />
                              <span className="font-medium text-sm">Spatial Program</span>
                            </div>
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-3 pb-3 space-y-3">
                            <div className="grid grid-cols-3 gap-2">
                              <div>
                                <Label className="text-xs text-muted-foreground">Width (m)</Label>
                                <Input 
                                  type="number" 
                                  placeholder="10" 
                                  value={spatialWidth} 
                                  onChange={(e) => setSpatialWidth(e.target.value)}
                                  className="h-8"
                                  data-testid="input-spatial-width"
                                />
                              </div>
                              <div>
                                <Label className="text-xs text-muted-foreground">Depth (m)</Label>
                                <Input 
                                  type="number" 
                                  placeholder="10" 
                                  value={spatialDepth} 
                                  onChange={(e) => setSpatialDepth(e.target.value)}
                                  className="h-8"
                                  data-testid="input-spatial-depth"
                                />
                              </div>
                              <div>
                                <Label className="text-xs text-muted-foreground">Height (m)</Label>
                                <Input 
                                  type="number" 
                                  placeholder="5" 
                                  value={spatialHeight} 
                                  onChange={(e) => setSpatialHeight(e.target.value)}
                                  className="h-8"
                                  data-testid="input-spatial-height"
                                />
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <Label className="text-xs text-muted-foreground">Capacity</Label>
                                <Input 
                                  type="number" 
                                  placeholder="50" 
                                  value={spatialCapacity} 
                                  onChange={(e) => setSpatialCapacity(e.target.value)}
                                  className="h-8"
                                  data-testid="input-spatial-capacity"
                                />
                              </div>
                              <div>
                                <Label className="text-xs text-muted-foreground">Density</Label>
                                <Select value={spatialDensity} onValueChange={setSpatialDensity}>
                                  <SelectTrigger className="h-8" data-testid="select-spatial-density">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {densityOptions.map(d => (
                                      <SelectItem key={d} value={d} className="capitalize">{d}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                        
                        {/* Material System */}
                        <Collapsible className="border rounded-md">
                          <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-materials">
                            <div className="flex items-center gap-2">
                              <Layers className="h-4 w-4 text-primary" />
                              <span className="font-medium text-sm">Material System</span>
                            </div>
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-3 pb-3 space-y-3">
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Primary</Label>
                              <div className="flex flex-wrap gap-1">
                                {materialOptions.primary.map(m => (
                                  <Badge
                                    key={m}
                                    variant={primaryMaterials.includes(m) ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setPrimaryMaterials(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
                                  >
                                    {m}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Secondary</Label>
                              <div className="flex flex-wrap gap-1">
                                {materialOptions.secondary.map(m => (
                                  <Badge
                                    key={m}
                                    variant={secondaryMaterials.includes(m) ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setSecondaryMaterials(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
                                  >
                                    {m}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Accents</Label>
                              <div className="flex flex-wrap gap-1">
                                {materialOptions.accents.map(m => (
                                  <Badge
                                    key={m}
                                    variant={accentMaterials.includes(m) ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setAccentMaterials(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
                                  >
                                    {m}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Sustainability</Label>
                              <div className="flex flex-wrap gap-1">
                                {materialOptions.sustainability.map(m => (
                                  <Badge
                                    key={m}
                                    variant={sustainabilityMaterials.includes(m) ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setSustainabilityMaterials(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
                                  >
                                    {m.replace("-", " ")}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                        
                        {/* Lighting & Atmosphere */}
                        <Collapsible className="border rounded-md">
                          <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-lighting">
                            <div className="flex items-center gap-2">
                              <Sun className="h-4 w-4 text-primary" />
                              <span className="font-medium text-sm">Lighting & Atmosphere</span>
                            </div>
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-3 pb-3 space-y-3">
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Type</Label>
                              <div className="flex flex-wrap gap-1">
                                {lightingOptions.types.map(t => (
                                  <Badge
                                    key={t}
                                    variant={lightingType === t ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setLightingType(prev => prev === t ? "" : t)}
                                  >
                                    {t}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <Label className="text-xs text-muted-foreground">Intensity</Label>
                                <Select value={lightingIntensity} onValueChange={setLightingIntensity}>
                                  <SelectTrigger className="h-8">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {lightingOptions.intensity.map(i => (
                                      <SelectItem key={i} value={i} className="capitalize">{i}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                              <div>
                                <Label className="text-xs text-muted-foreground">Time</Label>
                                <Select value={lightingTime} onValueChange={setLightingTime}>
                                  <SelectTrigger className="h-8">
                                    <SelectValue placeholder="Select..." />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {lightingOptions.timeReference.map(t => (
                                      <SelectItem key={t} value={t} className="capitalize">{t.replace("-", " ")}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                        
                        {/* Visualization & Camera */}
                        <Collapsible className="border rounded-md">
                          <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-camera">
                            <div className="flex items-center gap-2">
                              <Camera className="h-4 w-4 text-primary" />
                              <span className="font-medium text-sm">Visualization & Camera</span>
                            </div>
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-3 pb-3">
                            <div className="flex flex-wrap gap-1">
                              {cameraOptions.map(c => (
                                <Badge
                                  key={c}
                                  variant={cameraView === c ? "default" : "outline"}
                                  className="cursor-pointer capitalize text-xs"
                                  onClick={() => setCameraView(prev => prev === c ? "" : c)}
                                >
                                  {c.replace("-", " ")}
                                </Badge>
                              ))}
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                        
                        {/* Color & Mood */}
                        <Collapsible className="border rounded-md">
                          <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-color">
                            <div className="flex items-center gap-2">
                              <Palette className="h-4 w-4 text-primary" />
                              <span className="font-medium text-sm">Color & Mood</span>
                            </div>
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-3 pb-3 space-y-3">
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Dominant Color</Label>
                              <div className="flex flex-wrap gap-1">
                                {colorPaletteOptions.dominant.map(c => (
                                  <Badge
                                    key={c}
                                    variant={colorDominant === c ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setColorDominant(prev => prev === c ? "" : c)}
                                  >
                                    {c.replace("-", " ")}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Emotional Mood</Label>
                              <div className="flex flex-wrap gap-1">
                                {colorPaletteOptions.mood.map(m => (
                                  <Badge
                                    key={m}
                                    variant={colorMood === m ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setColorMood(prev => prev === m ? "" : m)}
                                  >
                                    {m}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                        
                        {/* Design Style (Hierarchical) */}
                        <Collapsible defaultOpen className="border rounded-md">
                          <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-style">
                            <div className="flex items-center gap-2">
                              <Brush className="h-4 w-4 text-primary" />
                              <span className="font-medium text-sm">Design Style</span>
                            </div>
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-3 pb-3 space-y-3">
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Primary Styles</Label>
                              <div className="flex flex-wrap gap-1">
                                {styleOptions.slice(0, 7).map(s => (
                                  <Badge
                                    key={s}
                                    variant={styleHierarchy.primary.includes(s) ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setStyleHierarchy(prev => ({
                                      ...prev,
                                      primary: prev.primary.includes(s) ? prev.primary.filter(x => x !== s) : [...prev.primary, s]
                                    }))}
                                    data-testid={`style-primary-${s}`}
                                  >
                                    {s}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Secondary Styles</Label>
                              <div className="flex flex-wrap gap-1">
                                {styleOptions.slice(7).map(s => (
                                  <Badge
                                    key={s}
                                    variant={styleHierarchy.secondary.includes(s) ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setStyleHierarchy(prev => ({
                                      ...prev,
                                      secondary: prev.secondary.includes(s) ? prev.secondary.filter(x => x !== s) : [...prev.secondary, s]
                                    }))}
                                    data-testid={`style-secondary-${s}`}
                                  >
                                    {s.replace("-", " ")}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Atmospheric</Label>
                              <div className="flex flex-wrap gap-1">
                                {["dramatic", "immersive", "dynamic", "serene", "bold"].map(s => (
                                  <Badge
                                    key={s}
                                    variant={styleHierarchy.atmospheric.includes(s) ? "default" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setStyleHierarchy(prev => ({
                                      ...prev,
                                      atmospheric: prev.atmospheric.includes(s) ? prev.atmospheric.filter(x => x !== s) : [...prev.atmospheric, s]
                                    }))}
                                    data-testid={`style-atmospheric-${s}`}
                                  >
                                    {s}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Excluded (styles to avoid)</Label>
                              <div className="flex flex-wrap gap-1">
                                {["classical", "art-deco", "baroque", "ornate", "traditional"].map(s => (
                                  <Badge
                                    key={s}
                                    variant={styleHierarchy.excluded.includes(s) ? "destructive" : "outline"}
                                    className="cursor-pointer capitalize text-xs"
                                    onClick={() => setStyleHierarchy(prev => ({
                                      ...prev,
                                      excluded: prev.excluded.includes(s) ? prev.excluded.filter(x => x !== s) : [...prev.excluded, s]
                                    }))}
                                    data-testid={`style-excluded-${s}`}
                                  >
                                    {s.replace("-", " ")}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                        
                        {/* Category/Domain */}
                        <Collapsible className="border rounded-md">
                          <CollapsibleTrigger className="flex items-center justify-between w-full p-3 hover:bg-muted/50" data-testid="section-category">
                            <div className="flex items-center gap-2">
                              <FolderKanban className="h-4 w-4 text-primary" />
                              <span className="font-medium text-sm">Category & Domain</span>
                            </div>
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          </CollapsibleTrigger>
                          <CollapsibleContent className="px-3 pb-3 space-y-3">
                            <div>
                              <Label className="text-xs text-muted-foreground mb-1 block">Project Domain</Label>
                              <p className="text-sm font-medium capitalize">{categoryInfo[project?.category || "set-design"]?.name || "Set Design"}</p>
                            </div>
                            <div>
                              <Label className="text-xs text-muted-foreground">Subcategory</Label>
                              <Select value={projectSubcategory} onValueChange={setProjectSubcategory}>
                                <SelectTrigger className="h-8" data-testid="select-subcategory">
                                  <SelectValue placeholder="Select subcategory..." />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="conceptual">Conceptual / Experimental</SelectItem>
                                  <SelectItem value="realistic">Realistic / Production-Ready</SelectItem>
                                  <SelectItem value="schematic">Schematic / Technical</SelectItem>
                                  <SelectItem value="mood-board">Mood Board / Inspiration</SelectItem>
                                  <SelectItem value="client-presentation">Client Presentation</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                      </div>
                    </ScrollArea>
                    <div className="pt-4 border-t mt-4">
                      <Button 
                        className="w-full gap-2" 
                        onClick={insertParametersToPrompt}
                        data-testid="button-insert-parameters"
                      >
                        <Send className="h-4 w-4" />
                        Insert to Prompt
                      </Button>
                    </div>
                  </SheetContent>
                </Sheet>
              </div>
              <p className="text-[10px] text-muted-foreground text-center mt-2 font-medium tracking-tight">
                AI-powered scenography for set design, architecture, and film visualization
              </p>
            </div>
          </div>
        </div>
      </div>
      
      {/* Lightbox Dialog */}
      <Dialog open={lightboxOpen} onOpenChange={setLightboxOpen}>
        <DialogContent className="max-w-[95vw] sm:max-w-4xl p-0 bg-transparent border-none shadow-none [&>button]:hidden">
          <div className="relative flex items-center justify-center">
            {lightboxItem && (
              <>
                {lightboxItem.type === "image" ? (
                  <img 
                    src={lightboxItem.url} 
                    alt={lightboxItem.name}
                    className="w-auto h-auto max-w-full max-h-[85vh] object-contain rounded-lg"
                  />
                ) : lightboxItem.type === "video" ? (
                  <video 
                    src={lightboxItem.url}
                    controls
                    autoPlay
                    className="w-auto h-auto max-w-full max-h-[85vh] rounded-lg"
                  />
                ) : (
                  <div className="p-8 text-center bg-card rounded-lg">
                    <FileCode className="h-16 w-16 mx-auto mb-4 text-muted-foreground" />
                    <p className="text-lg font-medium">{lightboxItem.name}</p>
                    <p className="text-sm text-muted-foreground">Preview not available for this file type</p>
                  </div>
                )}
                <div className="absolute top-2 right-2 flex gap-2">
                  <Button
                    variant="secondary"
                    size="icon"
                    className="rounded-full bg-background/80 backdrop-blur-sm"
                    onClick={() => handleDownload(lightboxItem.url, lightboxItem.name)}
                    data-testid="lightbox-download"
                  >
                    <Download className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="secondary"
                    size="icon"
                    className="rounded-full bg-background/80 backdrop-blur-sm"
                    onClick={() => setLightboxOpen(false)}
                    data-testid="lightbox-close"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
      
      {/* Edit Project Dialog */}
      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Project</DialogTitle>
            <DialogDescription>Update your project title and instructions</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="edit-title">Project Title</Label>
              <Input
                id="edit-title"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder="Enter project title"
                data-testid="input-edit-title"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-instructions">Instructions</Label>
              <Textarea
                id="edit-instructions"
                value={editInstructions}
                onChange={(e) => setEditInstructions(e.target.value)}
                placeholder="Set up instructions for AI in this project..."
                rows={4}
                data-testid="input-edit-instructions"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={() => updateProjectMutation.mutate({ title: editTitle, instructions: editInstructions })}
              disabled={updateProjectMutation.isPending}
              data-testid="button-save-project"
            >
              {updateProjectMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                "Save Changes"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      
      {/* Share Dialog */}
      <Dialog open={shareDialogOpen} onOpenChange={setShareDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Share className="h-5 w-5" />
              Share Project
            </DialogTitle>
            <DialogDescription>Share this project with others</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="flex items-center gap-2">
              <Input
                value={window.location.href}
                readOnly
                className="flex-1"
                data-testid="input-share-link"
              />
              <Button onClick={handleShare} className="gap-2" data-testid="button-copy-link">
                <Copy className="h-4 w-4" />
                Copy
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
