/**
 * One project: its scenes first, then its files, its conversations and its
 * other tools. Each part is read alone, so one that fails hides no other.
 */
import { useCallback, useEffect, useState } from "react";
import { Link, useRoute } from "wouter";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { MoreHorizontal, Share } from "lucide-react";
import { useAppContext } from "@/App";
import { LoadFailed, noAccess } from "@/components/no-access";
import { nextStatus, openDelete, openRename, setProjectStatus } from "@/components/lists/item-dialogs";
import { lastUsed } from "@/components/project/delete-conversation";
import { ProjectSessions } from "@/components/sessions/project-sessions";
import { NewSceneHere, PartState, ProjectScenes, ResumeScene, partCard, partTitle } from "@/components/project/project-scenes";
import { ShareSheet, useShareShortcut } from "@/components/review/share-sheet";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { sortFiles } from "@/lib/file-sort";
import { relativeTime } from "@/lib/relative-time";
import { PROJECTS_HREF } from "@/lib/workspaces";
import { bySavedTime } from "@/pages/dashboard";
import { formatBytes } from "@/lib/format-bytes";
import type { ProjectFile } from "@shared/files";
import type { DashboardScene, Project, ProjectChat } from "@shared/schema";

/** Newest files shown before the way to all of them. */
const FILES = 3;
const CHATS = 5;
const tile = `${partCard} flex min-h-11 min-w-0 flex-col gap-1 px-4 py-3 hover:bg-accent`;
const note = "text-xs text-muted-foreground";
const link = "inline-flex min-h-11 items-center underline underline-offset-4";

const empty = (query: UseQueryResult<unknown[]>) => query.data?.length === 0 && query.fetchStatus === "idle" && !query.isError;
/** An earlier empty list may miss something just added, so it is read again before it is believed. */
const unsure = (query: UseQueryResult<unknown[]>) => query.data?.length === 0 && !empty(query);

function ProjectPage({ id }: { id: string }) {
  const { setHeaderActions } = useAppContext();
  const client = useQueryClient();
  const project = useQuery<Project>({ queryKey: ["/api/projects", id], staleTime: 0 });
  const scenes = useQuery<DashboardScene[]>({ queryKey: ["/api/dashboard/scenes"], staleTime: 0 });
  const files = useQuery<ProjectFile[]>({ queryKey: ["/api/projects", id, "files"], staleTime: 0 });
  const chats = useQuery<ProjectChat[]>({ queryKey: ["/api/projects", id, "chats"], staleTime: 0 });
  const [sharing, setSharing] = useState(false);
  const share = useCallback(() => setSharing(true), []);
  useShareShortcut(share);

  const all = bySavedTime(scenes.data ?? []);
  const here = scenes.data && all.filter((scene) => scene.projectId === id);
  const count = here?.length;
  const title = project.data?.title, status = project.data?.status, nothingIn = count === 0 && !project.data?.lastMessage;
  useEffect(() => {
    if (title === undefined) return;
    const next = status && nextStatus({ status, empty: nothingIn });
    const item = { kind: "project", id, title, scenes: count } as const;
    setHeaderActions({
      title,
      rightElement: (
        <div className="flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="touch:h-11 touch:w-11" aria-label="Project options"><MoreHorizontal className="h-4 w-4" aria-hidden /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild className="min-h-11 cursor-pointer sm:min-h-0"><Link href={`/projects/${id}/references`}>Knowledge</Link></DropdownMenuItem>
              <DropdownMenuItem className="min-h-11 cursor-pointer sm:min-h-0" onSelect={() => openRename(item)}>Rename project…</DropdownMenuItem>
              {next && <DropdownMenuItem className="min-h-11 cursor-pointer sm:min-h-0" onSelect={() => void setProjectStatus(client, item, next.status)}>{next.label}</DropdownMenuItem>}
              <DropdownMenuItem className="min-h-11 cursor-pointer text-destructive sm:min-h-0" onSelect={() => openDelete(item)}>Delete project…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* A phone's top bar has no room for it: there it is in the page's last row. */}
          <Button size="sm" className="hidden gap-2 rounded-md touch:min-h-11 sm:inline-flex" data-testid="button-share" onClick={share}><Share className="h-4 w-4" aria-hidden />Share</Button>
        </div>
      ),
    });
    return () => setHeaderActions({});
  }, [id, title, status, count, nothingIn, client, setHeaderActions, share]);

  if (project.isLoading) return <p role="status" className="p-8">Opening project…</p>;
  if (!project.data || noAccess(project.error))
    return (
      <LoadFailed
        thing="project"
        error={project.error}
        onRetry={() => void project.refetch()}
        others={<Link href={PROJECTS_HREF} className="inline-flex items-center underline touch:min-h-11">All projects</Link>}
      />
    );

  const newest = sortFiles(files.data ?? [], "modified");
  const shown = newest.length > FILES + 1 ? newest.slice(0, FILES) : newest;
  const conversations = `/projects/${id}/conversations`;
  return (
    <div className="flex-1 overflow-auto">
      <div className="space-y-6 px-4 pb-8 pt-2 text-sm sm:px-8 lg:px-11">
        <header className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-80">
            <Link href={PROJECTS_HREF} className={`${link} text-xs text-muted-foreground`}>Projects</Link>
            {status === "completed" && <span className="text-xs text-muted-foreground"> · Completed</span>}
            <h1 tabIndex={-1} className="font-serif text-4xl leading-none focus:outline-none sm:text-[2.75rem] [overflow-wrap:anywhere]">{project.data.title}</h1>
          </div>
          {/* An empty project offers these where its scenes would be. */}
          {(count !== 0 || scenes.isError) && <NewSceneHere projectId={id} />}
          {here?.[0] && <ResumeScene scene={here[0]} first />}
          {project.isError && <div className="basis-full"><PartState query={project} what="project" /></div>}
        </header>
        <div className="flex flex-wrap gap-7">
          <div className="min-w-0 flex-[999_1_min(35rem,100%)] space-y-6">
            <ProjectScenes projectId={id} query={scenes} scenes={here} elsewhere={all.filter((scene) => scene.projectId !== id)} />
            <section aria-labelledby="project-files" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="project-files" tabIndex={-1} className={partTitle}>Files{newest.length ? ` · ${newest.length}` : ""}</h2>
                <Button asChild variant="outline" className="min-h-11"><Link href={`/files?project=${encodeURIComponent(id)}`}>Add files</Link></Button>
              </div>
              <PartState query={files} what="files" again={unsure(files)} />
              {empty(files) && <p className="text-muted-foreground">No files yet. Plans, photos and models you add stay with this project.</p>}
              {shown.length > 0 && (
                <ul className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(min(165px,100%),1fr))]">
                  {shown.map((file) => (
                    <li key={file.id} className="grid min-w-0">
                      <a href={file.url} target="_blank" rel="noopener noreferrer" title={file.name} className={tile}>
                        <span className="truncate">{file.name}</span>
                        <span className={note}>{formatBytes(file.size)} · added {relativeTime(file.createdAt)}</span>
                        <span className="sr-only">Opens in a new tab</span>
                      </a>
                    </li>
                  ))}
                  {newest.length > shown.length && (
                    <li className="grid min-w-0">
                      <Link href={`/files?project=${encodeURIComponent(id)}`} className={tile}>
                        <span>{newest.length - shown.length} more</span>
                        <span className={note}>Open Files</span>
                      </Link>
                    </li>
                  )}
                </ul>
              )}
            </section>
          </div>
          <div className="min-w-0 flex-[1_1_min(20rem,100%)] space-y-6">
            <section aria-labelledby="project-conversations" className="space-y-3">
              <h2 id="project-conversations" tabIndex={-1} className={partTitle}>Conversations{chats.data?.length ? ` · ${chats.data.length}` : ""}</h2>
              <PartState query={chats} what="conversations" again={unsure(chats)} />
              {empty(chats) && <p className="text-muted-foreground">No conversations yet.</p>}
              {!!chats.data?.length && (
                <ul className="space-y-3">
                  {chats.data.slice(0, CHATS).map((chat) => (
                    <li key={chat.id} className="grid min-w-0">
                      <Link href={`${conversations}?chat=${encodeURIComponent(chat.id)}`} className={tile}>
                        <span className="[overflow-wrap:anywhere]">{chat.title}</span>
                        <span className={note}>Last used {lastUsed(chat)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              <div>
                <Link href={conversations} className={link}>Open conversations</Link>
                <p className={note}>Messages, outputs, parameters, saved versions and connectors are there.</p>
              </div>
            </section>
            <ProjectSessions projectId={id} part />
            <nav aria-labelledby="project-more" className="space-y-1">
              <h2 id="project-more" className={partTitle}>Also in this project</h2>
              <ul className="flex flex-wrap gap-x-5">
                <li><Link href={`/tasks?project=${encodeURIComponent(id)}`} className={link}>Tasks</Link></li>
                <li><Link href={`/projects/${id}/estimates`} className={link}>Estimates</Link></li>
                <li><Link href={`/projects/${id}/deliveries`} className={link}>Who received what</Link></li>
                <li><Link href={`${conversations}?instructions=1`} className={link}>Instructions</Link></li>
                <li className="sm:hidden"><button type="button" className={link} onClick={share}>Share</button></li>
              </ul>
            </nav>
          </div>
        </div>
      </div>
      <ShareSheet open={sharing} onOpenChange={setSharing} projectId={id} />
    </div>
  );
}

export default function ProjectRoute() {
  const [, params] = useRoute("/projects/:id");
  return params?.id ? <ProjectPage key={params.id} id={params.id} /> : null;
}
