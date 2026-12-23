import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Scene, SceneObject } from "@shared/scene";
import { gamesSettings } from "@shared/lens/games/schema";
import { apiRequest } from "@/lib/queryClient";
import {
  optimizeLods,
  type LodReport,
  type LodLevel,
} from "@/lib/lod-optimize";
import { abortModel } from "@/components/studio/owned-model";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import { assetUrl, uploadBlob } from "./common";

export type LodSummary = Omit<LodReport, "levels"> & {
  objectId: string;
  sourceAsset: string;
  levels: Omit<LodLevel, "data">[];
};
/** One job shared by both Games controls. Never attach results to a newer
 * revision or another scene, and never retain generated binary buffers in UI state. */
export function useLodTask(scene: Scene) {
  const client = useQueryClient(),
    ticket = useRef(0),
    active = useRef<AbortController>(),
    committing = useRef(false);
  const [busy, setBusy] = useState<string | null>(null),
    [progress, setProgress] = useState(""),
    [error, setError] = useState(""),
    [report, setReport] = useState<LodSummary | null>(null);
  useEffect(
    () => () => {
      ticket.current++;
      active.current?.abort();
      active.current = undefined;
      committing.current = false;
    },
    [scene.id],
  );
  // Our own save can be broadcast before its HTTP response. Keep that commit
  // alive; other revision changes cancel any still-uncommitted generation.
  useEffect(() => {
    if (!committing.current) {
      ticket.current++;
      active.current?.abort();
      active.current = undefined;
      setBusy(null);
      setProgress("");
    }
  }, [scene.id, scene.revision]);
  useEffect(() => {
    setBusy(null);
    setError("");
    setReport(null);
    setProgress("");
  }, [scene.id]);
  const start = async (object: SceneObject) => {
    if (active.current) return;
    const current = ++ticket.current,
      controller = new AbortController();
    active.current = controller;
    committing.current = false;
    setBusy(object.id);
    setError("");
    setReport(null);
    try {
      if (!object.asset)
        throw new Error("Select an object with a stored model");
      const renderer = viewportBridge.renderer();
      if (!renderer)
        throw new Error("Open a WebGL viewport before making LODs");
      const result = await optimizeLods(
        assetUrl(object.asset),
        renderer,
        controller.signal,
        (message) => {
          if (ticket.current === current) setProgress(message);
        },
      );
      const keys: string[] = [];
      for (const level of result.levels) {
        abortModel(controller.signal);
        if (ticket.current !== current)
          throw new DOMException("Scene changed", "AbortError");
        setProgress(`Uploading verified LOD ${level.level} of 3…`);
        keys.push(
          await uploadBlob(
            new Blob([level.data], { type: "model/gltf-binary" }),
            "model/gltf-binary",
            controller.signal,
          ),
        );
      }
      abortModel(controller.signal);
      if (ticket.current !== current)
        throw new DOMException("Scene changed", "AbortError");
      committing.current = true;
      setProgress("Attaching verified LODs…");
      const m = gamesSettings(scene);
      const next: Scene = await (
        await apiRequest("POST", `/api/scenes/${scene.id}/ops`, {
          baseRevision: scene.revision,
          ops: [
            {
              type: "set scene setting",
              key: "lens-games",
              value: {
                ...m,
                lods: { ...m.lods, [object.id]: keys },
                lodSources: { ...m.lodSources, [object.id]: object.asset },
              },
            },
          ],
        })
      ).json();
      if (ticket.current === current) {
        setReport({
          ...result,
          objectId: object.id,
          sourceAsset: object.asset,
          levels: result.levels.map(({ data, ...level }) => level),
        });
        setProgress("LODs verified and saved.");
        setBusy(null);
        active.current = undefined;
        committing.current = false;
      }
      client.setQueryData<Scene>(["/api/scenes", scene.id], (previous) =>
        previous && previous.revision > next.revision ? previous : next,
      );
    } catch (e) {
      if (ticket.current === current) {
        setError(e instanceof Error ? e.message : "LOD generation failed");
        setProgress(
          controller.signal.aborted
            ? "LOD operation cancelled; source unchanged."
            : "",
        );
      }
    } finally {
      if (ticket.current === current) {
        active.current = undefined;
        committing.current = false;
        setBusy(null);
      }
    }
  };
  return {
    busy,
    progress,
    error,
    report,
    start,
    cancel: () => {
      if (!committing.current) {
        active.current?.abort();
        setProgress("Cancelling LOD operation…");
      }
    },
    canCancel: busy !== null && !committing.current,
  };
}
export type LodTask = ReturnType<typeof useLodTask>;
