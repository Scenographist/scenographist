import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { shownAccount } from "@/lib/shown-account";
import { serverReason } from "@/lib/request-reason";
import { uploadFailure } from "@/lib/upload-failure";
import { REFERENCE_IMAGE_TYPES, MAX_REFERENCE_IMAGE_BYTES, MAX_REFERENCE_TOTAL_BYTES } from "@shared/breakdown";
import type { Sketch } from "@/pages/draw";
import type { SceneForm } from "./new-scene-sheet";
/** The brief's reference images: chosen files and sketches are uploaded the same way. */
export function useReferenceImages({ user, references, setReferences, pictureName, setPictureNames, busy, setError }: SceneForm) {
  const [uploading, setUploading] = useState(false);
  /** The file field: Attach, beside the brief, opens it. */
  const picker = useRef<HTMLInputElement>(null);
  /** The strokes of the sketches made here, so they can be changed. They go with this form: after a reload only the picture is left. */
  const [drawings, setDrawings] = useState<Record<string, Sketch>>({});
  const setName = (key: string, sketch: Sketch) => {
    setDrawings((all) => ({ ...all, [key]: sketch }));
    setPictureNames((all) => ({ ...all, [key]: sketch.words }));
  };
  /** `sketch` came from the board. One that `replaces` another takes its place once it is stored, so six pictures stay six. */
  const upload = async (files: File[], wanted = () => true, { sketch, replaces }: { sketch?: Sketch; replaces?: string } = {}) => {
    // The disabled form still takes a dropped file.
    if (busy) return false;
    if (!replaces && files.length + references.length > 6) {
      setError("Choose up to six reference images");
      return false;
    }
    setUploading(true);
    setError("");
    try {
      if (files.reduce((total, file) => total + file.size, 0) > MAX_REFERENCE_TOTAL_BYTES)
        throw new Error("Reference images must total at most 15 MB");
      for (const file of files) {
        if (!(REFERENCE_IMAGE_TYPES as readonly string[]).includes(file.type))
          throw new Error("Use PNG, JPEG or WebP images");
        if (!file.size || file.size > MAX_REFERENCE_IMAGE_BYTES)
          throw new Error("Each reference image must be non-empty and at most 5 MB");
      }
      for (const file of files) {
        const res = await fetch("/api/assets", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": file.type, ...shownAccount(user?.id) },
          body: file,
        });
        if (!res.ok) throw await uploadFailure(res);
        const receipt = await res.json();
        if (typeof receipt?.key !== "string" || !receipt.key.trim())
          throw new Error("Upload failed: missing asset receipt");
        // Keep each acknowledged upload if a later file is interrupted, so
        // retrying that file does not discard or upload its siblings again.
        if (!wanted()) continue;
        setReferences((values) => replaces ? values.map((key) => key === replaces ? receipt.key : key) : [...values, receipt.key]);
        if (sketch) setName(receipt.key, sketch);
      }
      return true;
    } catch (e) {
      if (wanted()) setError(e instanceof Error ? serverReason(e.message) : "Upload failed");
      return false;
    } finally {
      setUploading(false);
    }
  };
  return { references, setReferences, uploading, upload, picker, drawings, setName, pictureName };
}
export function ReferenceImages({ references, setReferences, uploading, upload, picker, drawings, pictureName, onEdit }: ReturnType<typeof useReferenceImages> & {
  /** Opens the board on a sketch made in this form. */
  onEdit: (key: string) => void;
}) {
  const id = useId();
  return (
    <div
      className="border border-dashed p-3 text-muted-foreground"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void upload(Array.from(e.dataTransfer.files));
      }}
    >
      <label>
        Reference images · {references.length}/6
        <input
          ref={picker}
          className="hidden"
          type="file"
          multiple
          accept={REFERENCE_IMAGE_TYPES.join(",")}
          disabled={uploading || references.length >= 6}
          // Emptied, so the same file can be chosen again after a failed upload.
          onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; void upload(files); }}
        />
      </label>
      {uploading && <p role="status">Uploading images…</p>}
      {!!references.length && <p className="mt-1 text-xs">Pictures are for reference. They set no measurements.</p>}
      {/* By place, so that focus stays on Edit when the picture there is another one. */}
      {references.map((key, i) => (
        <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-foreground">
          <img
            alt={pictureName(key)}
            className="h-14 w-20 shrink-0 rounded bg-white object-contain"
            src={`/api/assets/${key}`}
          />
          <span id={`${id}-${i}`} className="min-w-0 flex-1 basis-32 break-words">{pictureName(key)}</span>
          {drawings[key] && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8 touch:min-h-11" aria-describedby={`${id}-${i}`} aria-haspopup="dialog" disabled={uploading} onClick={() => onEdit(key)}>Edit</Button>
          )}
          <button
            type="button"
            className="underline min-h-11 min-w-11 sm:min-h-6"
            aria-describedby={`${id}-${i}`}
            onClick={() =>
              setReferences((keys) => keys.filter((k) => k !== key))
            }
          >
            Remove
          </button>
        </div>
      ))}
    </div>
  );
}
