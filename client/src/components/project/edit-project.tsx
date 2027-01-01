import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { PartState } from "@/components/project/project-scenes";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { Project } from "@shared/schema";

type Text = Required<Pick<Project, "title" | "instructions">>;

/**
 * A project's title and instructions. They are read again each time this opens
 * and only what the person changed is sent, so older text never replaces newer.
 */
function EditForm({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { toast } = useToast();
  const query = useQuery<Project>({ queryKey: ["/api/projects", projectId], staleTime: 0 });
  // Taken once: a later read of the project must not replace what is being typed.
  const [read, setRead] = useState<Text | null>(null);
  const [text, setText] = useState<Text>({ title: "", instructions: "" });
  if (!read && query.isSuccess && query.isFetchedAfterMount) {
    const now = { title: query.data.title, instructions: query.data.instructions ?? "" };
    setRead(now);
    setText(now);
  }
  const save = useMutation({
    mutationFn: (changed: Partial<Text>) => apiRequest("PATCH", `/api/projects/${projectId}`, changed),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      onClose();
      toast({ title: "Project updated", description: "Your changes have been saved." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update project.", variant: "destructive" });
    },
  });
  const submit = () => {
    const changed: Partial<Text> = {};
    if (text.title !== read?.title) changed.title = text.title;
    if (text.instructions !== read?.instructions) changed.instructions = text.instructions;
    if (Object.keys(changed).length) save.mutate(changed);
    else onClose();
  };
  return (
    <>
      {read ? (
        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="edit-title">Project Title</Label>
            <Input
              id="edit-title"
              autoFocus
              value={text.title}
              onChange={(e) => setText({ ...text, title: e.target.value })}
              placeholder="Enter project title"
              data-testid="input-edit-title"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="edit-instructions">Instructions</Label>
            <Textarea
              id="edit-instructions"
              value={text.instructions}
              onChange={(e) => setText({ ...text, instructions: e.target.value })}
              placeholder="Notes to keep with this project"
              rows={4}
              data-testid="input-edit-instructions"
            />
          </div>
        </div>
      ) : (
        <div className="py-4 text-sm"><PartState query={query} what="title and instructions" again /></div>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit} disabled={!read || save.isPending} data-testid="button-save-project">
          {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Changes"}
        </Button>
      </DialogFooter>
    </>
  );
}

export function EditProject({ projectId, open, onOpenChange, returnFocus }: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}>
        <DialogHeader>
          <DialogTitle>Edit Project</DialogTitle>
          <DialogDescription>Update your project title and instructions</DialogDescription>
        </DialogHeader>
        <EditForm projectId={projectId} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
