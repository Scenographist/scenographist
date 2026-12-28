import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { nextStatus, openDelete, openRename, setProjectStatus, type ListedItem } from "./item-dialogs";
import type { ProjectStatus } from "@shared/schema";

function StatusItem({ item, now }: { item: ListedItem; now: ProjectStatus }) {
  const client = useQueryClient(), next = nextStatus(now);
  return <DropdownMenuItem className="min-h-11 gap-3 sm:min-h-0" onSelect={() => void setProjectStatus(client, item, next.status)}><CircleCheck className="h-4 w-4" aria-hidden /> {next.label}</DropdownMenuItem>;
}

/** Rename and Delete for one row or card of a list (#353), and Mark completed for a project (#1087). */
export function ItemMenu({ item }: { item: ListedItem }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 sm:h-9 sm:w-9" aria-label={`Actions for ${item.title}`}>
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem className="min-h-11 gap-3 sm:min-h-0" onSelect={() => openRename(item)}><Pencil className="h-4 w-4" aria-hidden /> Rename…</DropdownMenuItem>
        {item.status && <StatusItem item={item} now={item.status} />}
        <DropdownMenuItem className="min-h-11 gap-3 text-destructive sm:min-h-0" onSelect={() => openDelete(item)}><Trash2 className="h-4 w-4" aria-hidden /> Delete…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
