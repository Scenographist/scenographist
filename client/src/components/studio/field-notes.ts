/**
 * Field mode draft notes (#156). A draft is the person's text about one scene
 * object, kept in this browser as they type. It is not a review comment and is
 * never posted on its own: posting goes through a saved take's review, which
 * reads the text from this browser. It is never put in the link. Nothing here writes the scene.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Scene } from "@shared/scene";
import type { Measured } from "./measure-model";

export const FIELD_NOTES_KEY = "scenographist.field-notes";
/** The longest comment a review takes. */
export const COMMENT_LIMIT = 4000;
export type FieldNotes = Record<string, string>;

type ReadStore = Pick<Storage, "getItem"> | undefined;
type WriteStore = Pick<Storage, "setItem" | "removeItem"> | undefined;

function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

const storeKey = (sceneId: string) => `${FIELD_NOTES_KEY}.${sceneId}`;

/** Drafts for one scene, by object id. Missing, blocked or malformed storage reads as none. */
export function readFieldNotes(sceneId: string, storage: ReadStore = safeStorage()): FieldNotes {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(storeKey(sceneId)) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== ""));
  } catch {
    return {};
  }
}

/** Returns the next drafts; an empty text removes that object's draft. */
export function withFieldNote(notes: FieldNotes, objectId: string, text: string): FieldNotes {
  const next = { ...notes };
  if (text.trim()) next[objectId] = text;
  else delete next[objectId];
  return next;
}

export function storeFieldNotes(sceneId: string, notes: FieldNotes, storage: WriteStore = safeStorage()) {
  try {
    if (Object.keys(notes).length) storage?.setItem(storeKey(sceneId), JSON.stringify(notes));
    else storage?.removeItem(storeKey(sceneId));
  } catch {
    // Private windows and blocked storage keep drafts for this visit only.
  }
}

/** After its text was posted to a review: the draft goes, unless it was changed meanwhile. */
export function clearPostedNote(sceneId: string, objectId: string, posted: string, storage: Storage | undefined = safeStorage()) {
  const notes = readFieldNotes(sceneId, storage);
  if (notes[objectId]?.trim() === posted.trim()) storeFieldNotes(sceneId, withFieldNote(notes, objectId, ""), storage);
}

/** Appends a measured distance to a draft on its own line. */
export function attachToNote(text: string, line: string) {
  return text.trim() ? `${text.replace(/\s+$/, "")}\n${line}` : line;
}

/** Drafts for the scene, stored as they change. */
export function useFieldNotes(sceneId: string | undefined) {
  const [state, setState] = useState<{ sceneId?: string; notes: FieldNotes }>(() => ({ sceneId, notes: sceneId ? readFieldNotes(sceneId) : {} }));
  useEffect(() => {
    if (state.sceneId !== sceneId) setState({ sceneId, notes: sceneId ? readFieldNotes(sceneId) : {} });
  }, [sceneId, state.sceneId]);
  // Another tab's change is the current draft here too, and is not overwritten
  // by the next one typed here. (No key: the whole store was cleared.)
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (sceneId && (event.key === null || event.key === storeKey(sceneId))) setState({ sceneId, notes: readFieldNotes(sceneId) });
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [sceneId]);
  const notes = state.sceneId === sceneId ? state.notes : {};
  const setNote = useCallback((objectId: string, text: string) => {
    setState(current => {
      if (!current.sceneId) return current;
      const next = withFieldNote(current.notes, objectId, text);
      storeFieldNotes(current.sceneId, next);
      return { ...current, notes: next };
    });
  }, []);
  return [notes, setNote] as const;
}

/** Everything a distance depends on: a rename does not change it. */
export const geometryOf = (scene: Pick<Scene, "objects">) => scene.objects.map((o) => [o.id, o.parentId, o.kind, o.params, o.position, o.rotation, o.size, o.asset, o.visible]);
/** The distance measured in Field, kept across Studio's layouts. A geometry
 * change clears it, wherever it was made; entering Field again does not. */
export function useFieldMeasurement(scene: Scene | undefined) {
  const [measurement, setMeasurement] = useState<Measured | null>(null);
  const geometry = scene && JSON.stringify([scene.id, geometryOf(scene)]);
  const measured = useRef(geometry);
  useEffect(() => {
    if (measured.current === geometry) return;
    measured.current = geometry;
    setMeasurement(null);
  }, [geometry]);
  return [measurement, setMeasurement] as const;
}
