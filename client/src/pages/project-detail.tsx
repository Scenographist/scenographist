import { useState } from "react";
import { useRoute, Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  Settings,
  Download,
  History,
  FileText,
  Image,
  Box,
  RefreshCw,
  Upload,
  Clapperboard,
  Theater,
  Film,
  Home,
  Building2,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ChatMessage } from "@/components/chat/chat-message";
import { ChatInput } from "@/components/chat/chat-input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { categoryInfo, chatTypeInfo } from "@shared/schema";
import type { Project, ChatMessage as ChatMessageType, ProjectVersion, ProjectCategory, FileAttachment } from "@shared/schema";

const categoryIcons: Record<ProjectCategory, React.ComponentType<{ className?: string }>> = {
  "set-design": Clapperboard,
  "stage-design": Theater,
  "film-scenography": Film,
  "interior-design": Home,
  "architecture-concept": Building2,
};

export default function ProjectDetail() {
  const [, params] = useRoute("/projects/:id");
  const projectId = params?.id;
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("chat");

  const { data: project, isLoading: projectLoading } = useQuery<Project>({
    queryKey: ["/api/projects", projectId],
    enabled: !!projectId,
  });

  const { data: messages = [], isLoading: messagesLoading } = useQuery<ChatMessageType[]>({
    queryKey: ["/api/projects", projectId, "messages"],
    enabled: !!projectId,
  });

  const { data: versions = [] } = useQuery<ProjectVersion[]>({
    queryKey: ["/api/projects", projectId, "versions"],
    enabled: !!projectId,
  });

  const sendMessageMutation = useMutation({
    mutationFn: async ({ content, attachments }: { content: string; attachments?: FileAttachment[] }) => {
      const response = await apiRequest("POST", `/api/projects/${projectId}/messages`, {
        content,
        attachments,
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "messages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to send message. Please try again.",
        variant: "destructive",
      });
    },
  });

  const handleSendMessage = (content: string, attachments?: FileAttachment[]) => {
    sendMessageMutation.mutate({ content, attachments });
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  };

  if (projectLoading) {
    return (
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="border-b px-4 py-3 flex items-center gap-4">
          <Skeleton className="h-10 w-10 rounded-md" />
          <div>
            <Skeleton className="h-5 w-48 mb-1" />
            <Skeleton className="h-4 w-32" />
          </div>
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
          <Button>Back to Projects</Button>
        </Link>
      </div>
    );
  }

  const Icon = categoryIcons[project.category];
  const chatInfo = chatTypeInfo[project.chatType];

  const allOutputs = messages
    .filter((m) => m.outputs && m.outputs.length > 0)
    .flatMap((m) => m.outputs!);

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="border-b px-4 py-3 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/projects">
            <Button variant="ghost" size="icon" data-testid="button-back">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center shrink-0">
            <Icon className="h-5 w-5 text-muted-foreground" />
          </div>
          <div className="min-w-0">
            <h1 className="font-semibold truncate">{project.title}</h1>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span>{categoryInfo[project.category].name}</span>
              <span className="text-xs">•</span>
              <Badge variant="outline" className="text-xs">
                {chatInfo.name}
              </Badge>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" className="gap-2" data-testid="button-export">
            <Download className="h-4 w-4" />
            Export
          </Button>
          <Button variant="ghost" size="icon" data-testid="button-settings">
            <Settings className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="flex-1 flex overflow-hidden">
        <div className="flex-1 flex flex-col min-w-0">
          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col overflow-hidden">
            <div className="border-b px-4 shrink-0">
              <TabsList className="h-11">
                <TabsTrigger value="chat" data-testid="tab-chat">Chat</TabsTrigger>
                <TabsTrigger value="outputs" data-testid="tab-outputs">AI Outputs</TabsTrigger>
                <TabsTrigger value="cad" data-testid="tab-cad">CAD</TabsTrigger>
                <TabsTrigger value="versions" data-testid="tab-versions">Versions</TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="chat" className="flex-1 flex flex-col overflow-hidden m-0">
              <ScrollArea className="flex-1 p-4">
                <div className="space-y-6 max-w-3xl mx-auto">
                  {messagesLoading ? (
                    [1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-24 w-full" />
                    ))
                  ) : messages.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 text-center">
                      <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                        <Icon className="h-8 w-8 text-muted-foreground" />
                      </div>
                      <h3 className="text-lg font-medium mb-2">Start designing</h3>
                      <p className="text-muted-foreground max-w-sm">
                        Describe your vision and let AI generate concepts, renders, and CAD outputs for your {categoryInfo[project.category].name.toLowerCase()} project.
                      </p>
                    </div>
                  ) : (
                    messages.map((message) => (
                      <ChatMessage key={message.id} message={message} />
                    ))
                  )}
                  {sendMessageMutation.isPending && (
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span className="text-sm">Generating response...</span>
                    </div>
                  )}
                </div>
              </ScrollArea>
              <ChatInput
                chatType={project.chatType}
                onSendMessage={handleSendMessage}
                disabled={sendMessageMutation.isPending}
              />
            </TabsContent>

            <TabsContent value="outputs" className="flex-1 overflow-auto m-0 p-4">
              {allOutputs.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                    <Image className="h-8 w-8 text-muted-foreground" />
                  </div>
                  <h3 className="text-lg font-medium mb-2">No outputs yet</h3>
                  <p className="text-muted-foreground">
                    Start a conversation to generate AI outputs
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 max-w-5xl mx-auto">
                  {allOutputs.map((output) => (
                    <Card key={output.id} className="overflow-hidden">
                      <div className="aspect-video bg-muted relative">
                        {output.type === "image" && (
                          <img
                            src={output.url}
                            alt={output.prompt}
                            className="w-full h-full object-cover"
                          />
                        )}
                        {output.type !== "image" && (
                          <div className="flex items-center justify-center h-full">
                            <Box className="h-12 w-12 text-muted-foreground" />
                          </div>
                        )}
                        <Badge className="absolute top-2 right-2">
                          {output.type.toUpperCase()}
                        </Badge>
                      </div>
                      <CardContent className="p-3">
                        <p className="text-sm text-muted-foreground truncate">
                          {output.prompt}
                        </p>
                        <div className="flex items-center justify-between mt-2">
                          <span className="text-xs text-muted-foreground">
                            {output.resolution || output.format}
                          </span>
                          <Button variant="ghost" size="sm">
                            <Download className="h-3 w-3 mr-1" />
                            Download
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </TabsContent>

            <TabsContent value="cad" className="flex-1 overflow-auto m-0 p-4">
              <div className="max-w-3xl mx-auto space-y-6">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg flex items-center gap-2">
                      <Box className="h-5 w-5" />
                      CAD Outputs
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {project.chatType === "concept" ? (
                      <div className="text-center py-8">
                        <p className="text-muted-foreground mb-4">
                          Full CAD export is limited in Concept mode.
                        </p>
                        <Badge variant="outline">
                          Upgrade to Studio or Production for full CAD
                        </Badge>
                      </div>
                    ) : (
                      <>
                        <div className="grid gap-4 sm:grid-cols-2">
                          <Card className="hover-elevate cursor-pointer">
                            <CardContent className="p-4 flex items-center gap-3">
                              <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center">
                                <FileText className="h-5 w-5" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="font-medium truncate">stage-model.dxf</p>
                                <p className="text-xs text-muted-foreground">DXF Format</p>
                              </div>
                              <Button variant="ghost" size="icon">
                                <Download className="h-4 w-4" />
                              </Button>
                            </CardContent>
                          </Card>
                          <Card className="hover-elevate cursor-pointer">
                            <CardContent className="p-4 flex items-center gap-3">
                              <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center">
                                <Box className="h-5 w-5" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="font-medium truncate">stage-model.obj</p>
                                <p className="text-xs text-muted-foreground">OBJ Format</p>
                              </div>
                              <Button variant="ghost" size="icon">
                                <Download className="h-4 w-4" />
                              </Button>
                            </CardContent>
                          </Card>
                        </div>
                        <Separator />
                        <div>
                          <h4 className="font-medium mb-2">Geometry Description</h4>
                          <div className="rounded-md bg-muted p-4 font-mono text-sm">
                            <p>Dimensions: {project.spatialConstraints.width || 0}m x {project.spatialConstraints.depth || 0}m x {project.spatialConstraints.height || 0}m</p>
                            <p>Elements: 12 structural components</p>
                            <p>Materials: Wood, Metal, Fabric</p>
                          </div>
                        </div>
                      </>
                    )}
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="versions" className="flex-1 overflow-auto m-0 p-4">
              <div className="max-w-3xl mx-auto space-y-4">
                {versions.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                      <History className="h-8 w-8 text-muted-foreground" />
                    </div>
                    <h3 className="text-lg font-medium mb-2">No versions yet</h3>
                    <p className="text-muted-foreground">
                      Versions will be created as you iterate on your design
                    </p>
                  </div>
                ) : (
                  versions.map((version) => (
                    <Card key={version.id}>
                      <CardContent className="p-4 flex items-center justify-between gap-4">
                        <div className="flex items-center gap-4">
                          <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
                            <span className="font-semibold">v{version.version}</span>
                          </div>
                          <div>
                            <p className="font-medium">{version.description}</p>
                            <p className="text-sm text-muted-foreground">
                              {version.modelVersion} • {formatDate(version.timestamp)}
                            </p>
                          </div>
                        </div>
                        <Button variant="outline" size="sm" className="gap-2">
                          <RefreshCw className="h-3 w-3" />
                          Restore
                        </Button>
                      </CardContent>
                    </Card>
                  ))
                )}
              </div>
            </TabsContent>
          </Tabs>
        </div>

        <div className="w-64 border-l bg-sidebar hidden lg:flex flex-col shrink-0">
          <div className="p-4 border-b">
            <h3 className="font-semibold text-sm">Project Files</h3>
          </div>
          <div className="flex-1 p-4 space-y-3">
            <div
              className="border-2 border-dashed rounded-lg p-4 text-center hover:border-primary hover:bg-primary/5 transition-colors cursor-pointer"
              data-testid="drop-zone-files"
            >
              <Upload className="h-6 w-6 mx-auto mb-2 text-muted-foreground" />
              <p className="text-xs text-muted-foreground">
                Drop files here or click to upload
              </p>
            </div>
            <p className="text-xs text-muted-foreground text-center">
              No files uploaded yet
            </p>
          </div>
          <Separator />
          <div className="p-4">
            <h3 className="font-semibold text-sm mb-3">Parameters</h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Width</span>
                <span>{project.spatialConstraints.width || "-"}m</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Depth</span>
                <span>{project.spatialConstraints.depth || "-"}m</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Height</span>
                <span>{project.spatialConstraints.height || "-"}m</span>
              </div>
              {project.spatialConstraints.audienceCapacity && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Capacity</span>
                  <span>{project.spatialConstraints.audienceCapacity}</span>
                </div>
              )}
            </div>
          </div>
          <Separator />
          <div className="p-4">
            <h3 className="font-semibold text-sm mb-3">Design Intent</h3>
            <div className="flex flex-wrap gap-1">
              {project.designIntent.styles.map((style) => (
                <Badge key={style} variant="secondary" className="text-xs capitalize">
                  {style}
                </Badge>
              ))}
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              {project.designIntent.mood}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
