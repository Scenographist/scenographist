import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type MutableRefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { LengthInput } from "@/components/ui/length-input";
import { Input } from "@/components/ui/input";
import { CostLine } from "@/components/ui/cost-line";
import {
  WholeSceneParameters,
  useWholeSceneParameters,
} from "@/components/studio/whole-scene-parameters";
import { useDebouncedCallback } from "@/hooks/use-debounce";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { apiRequest } from "@/lib/queryClient";
import {
  breakdownSummary,
  REFERENCE_IMAGE_TYPES, MAX_REFERENCE_IMAGE_BYTES, MAX_REFERENCE_TOTAL_BYTES,
  type Breakdown,
  type BreakdownRow,
} from "@shared/breakdown";
import { disciplineSchema, type Discipline, type Scene } from "@shared/scene";
import type { Project } from "@shared/schema";
/** GET /api/breakdowns/price: one model call, priced from the #9 table. */
export interface BreakdownPrice {
  state: "known";
  credits: number;
  usd: number;
  unit: string;
  minutes: number;
  model: string;
  readsImages: boolean;
  imagesNote: string | null;
}
/** The failed breakdown id an error response carries, if any. */
export function failedBreakdownId(message: string): string | null {
  const body = message.replace(/^\d{3}:\s*/, "");
  try {
    const parsed = JSON.parse(body) as { details?: { breakdownId?: unknown } };
    return typeof parsed.details?.breakdownId === "string" ? parsed.details.breakdownId : null;
  } catch {
    return null;
  }
}
/** The readable part of an API error ("502: {json}" → its error text). */
export function errorText(message: string): string {
  const body = message.replace(/^\d{3}:\s*/, "");
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : message;
  } catch {
    return message;
  }
}
export interface NewSceneInput {
  projectId?: string;
  brief?: string;
  discipline?: Discipline;
  referenceKeys?: string[];
  startBreakdown?: boolean;
}
export function openNewScene(input: NewSceneInput = {}) {
  window.dispatchEvent(
    new CustomEvent("scenographist:new-scene", { detail: input }),
  );
}
export function NewSceneSheet({ children }: { children?: ReactNode }) {
  const sequence = useRef(0);
  const beforeClose = useRef<(() => Promise<boolean>) | null>(null);
  const [input, setInput] = useState<{ value: NewSceneInput; id: number } | null>(null);
  useEffect(() => {
    const open = (e: Event) =>
      setInput({ value: (e as CustomEvent<NewSceneInput>).detail, id: ++sequence.current });
    window.addEventListener("scenographist:new-scene", open);
    return () => window.removeEventListener("scenographist:new-scene", open);
  }, []);
  return (
    <Sheet
      open={input !== null}
      onOpenChange={(open) => {
        if (!open) {
          const closingId = input?.id;
          void (beforeClose.current?.() ?? Promise.resolve(true)).then(saved => {
            if (saved) setInput(current => current?.id === closingId ? null : current);
          });
        }
      }}
    >
      <SheetContent className="w-full sm:max-w-5xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>New scene</SheetTitle>
          <SheetDescription>
            Brief → Breakdown → Confirm. No scene objects are saved before
            confirmation.
          </SheetDescription>
        </SheetHeader>
        {input &&
          (children ?? (
            <BreakdownFlow key={input.id} initial={input.value}
              beforeClose={beforeClose}
              isCurrent={() => sequence.current === input.id}
              onClose={() => setInput(current => current?.id === input.id ? null : current)} />
          ))}
      </SheetContent>
    </Sheet>
  );
}
function BreakdownFlow({
  initial,
  onClose,
  isCurrent,
  beforeClose,
}: {
  initial: NewSceneInput;
  onClose: () => void;
  isCurrent: () => boolean;
  beforeClose: MutableRefObject<(() => Promise<boolean>) | null>;
}) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const units = useDisplayUnits();
  const [, navigate] = useLocation(),
    parameters = useWholeSceneParameters(initial.brief ?? "");
  const { message: brief, setMessage: setBrief } = parameters;
  const { data: projects = [] } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });
  const [projectId, setProjectId] = useState(initial.projectId ?? ""),
    [discipline, setDiscipline] = useState<Discipline>(
      initial.discipline ?? "stage",
    ),
    [references, setReferences] = useState(initial.referenceKeys ?? []),
    [fixed, setFixed] = useState(false),
    [dimensions, setDimensions] = useState({
      width: 24,
      depth: 18,
      height: 12,
    });
  const [step, setStep] = useState(initial.startBreakdown ? 1 : 0),
    [breakdown, setBreakdown] = useState<Breakdown | null>(null),
    [busy, setBusy] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [hover, setHover] = useState<number | null>(null),
    [uploading, setUploading] = useState(false),
    [closeRefused, setCloseRefused] = useState(false);
  const latest = useRef(breakdown);
  latest.current = breakdown;
  const priceQuery = useQuery<BreakdownPrice>({
    queryKey: [`/api/breakdowns/price?references=${references.length}`],
    staleTime: 0,
  });
  const price = priceQuery.data;
  const priceReady = !!price && !priceQuery.isError && !priceQuery.isFetching;
  const dirty = useRef(false),
    savingPromise = useRef<Promise<boolean> | null>(null),
    started = useRef(false);
  const storageKey = `breakdown-draft:${projectId}`;
  const saveNow = useCallback(async (): Promise<boolean> => {
    if (savingPromise.current) {
      if (!(await savingPromise.current)) return false;
    }
    const current = latest.current;
    if (!dirty.current || !current) return true;
    dirty.current = false;
    setSaving(true);
    const task = (async () => {
      try {
        const rows = current.rows.map(({ source, assumed, ...row }) => row);
        const result = await apiRequest(
          "PATCH",
          `/api/breakdowns/${current.id}`,
          { rows, header: current.header },
        );
        const saved = (await result.json()) as Breakdown;
        if (!dirty.current) {
          latest.current = saved;
          setBreakdown(saved);
        }
        setError("");
        return true;
      } catch (e) {
        dirty.current = true;
        setError(e instanceof Error ? errorText(e.message) : "Could not save edits");
        return false;
      } finally {
        setSaving(false);
        savingPromise.current = null;
      }
    })();
    savingPromise.current = task;
    return task;
  }, []);
  useEffect(() => {
    const close = async () => {
      const saved = await saveNow();
      setCloseRefused(!saved);
      return saved;
    };
    beforeClose.current = close;
    return () => { if (beforeClose.current === close) beforeClose.current = null; };
  }, [beforeClose, saveNow]);
  const debounceSave = useDebouncedCallback(
    useCallback(() => {
      void saveNow();
    }, [saveNow]),
    450,
  );
  function change(next: Breakdown) {
    latest.current = next;
    setBreakdown(next);
    dirty.current = true;
    debounceSave();
  }
  const start = useCallback(async () => {
    if (!priceReady) {
      setError("Breakdown price unavailable. Retry the price before starting.");
      return;
    }
    if (!projectId) {
      setError("Choose a project for the scene");
      return;
    }
    setBusy(true);
    setError("");
    setStep(1);
    try {
      const res = await apiRequest("POST", "/api/breakdowns", {
        projectId,
        brief,
        discipline,
        referenceKeys: references,
        ...(fixed ? { fixedDimensions: dimensions } : {}),
      });
      const b = (await res.json()) as Breakdown;
      setBreakdown(b);
      if (isCurrent()) sessionStorage.setItem(`breakdown-draft:${projectId}`, b.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Breakdown failed";
      setError(errorText(message));
      // The run is stored as failed; load it so the failed state can retry it.
      const failedId = failedBreakdownId(message);
      if (failedId && isCurrent()) {
        sessionStorage.setItem(`breakdown-draft:${projectId}`, failedId);
        await apiRequest("GET", `/api/breakdowns/${failedId}`)
          .then((r) => r.json())
          .then((b: Breakdown) => setBreakdown(b))
          .catch(() => undefined);
      }
    } finally {
      setBusy(false);
    }
  }, [projectId, brief, discipline, references, fixed, dimensions, priceReady, isCurrent]);
  const retry = useCallback(async () => {
    if (!latest.current || !priceReady) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest("POST", `/api/breakdowns/${latest.current.id}/retry`, {});
      setBreakdown((await res.json()) as Breakdown);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Breakdown failed";
      setError(errorText(message));
      await apiRequest("GET", `/api/breakdowns/${latest.current.id}`)
        .then((r) => r.json())
        .then((b: Breakdown) => setBreakdown(b))
        .catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }, [priceReady]);
  useEffect(() => {
    if (initial.startBreakdown && priceReady && !started.current) {
      started.current = true;
      void start();
    }
  }, [initial.startBreakdown, start, priceReady]);
  useEffect(() => {
    if (initial.startBreakdown || !projectId) return;
    const id = sessionStorage.getItem(storageKey);
    if (!id) return;
    let active = true;
    apiRequest("GET", `/api/breakdowns/${id}`)
      .then((r) => r.json())
      .then((b: Breakdown) => {
        if (active && b.status !== "confirmed") {
          setBreakdown(b);
          setBrief(b.brief);
          setDiscipline(b.discipline);
          setReferences(b.referenceKeys);
          setStep(1);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, storageKey, initial.startBreakdown]);
  useEffect(() => {
    if (breakdown?.status !== "working") return;
    const timer = setInterval(() => {
      apiRequest("GET", `/api/breakdowns/${breakdown.id}`)
        .then((r) => r.json())
        .then(setBreakdown)
        .catch((e) => setError(e.message));
    }, 1200);
    return () => clearInterval(timer);
  }, [breakdown?.id, breakdown?.status]);
  const confirm = useCallback(async () => {
    if (!latest.current || busy) return;
    if (!(await saveNow())) return;
    if (dirty.current && !(await saveNow())) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest(
        "POST",
        `/api/breakdowns/${latest.current.id}/confirm`,
        {},
      );
      const scene = (await res.json()) as Scene;
      if (!mounted.current || !isCurrent()) return;
      sessionStorage.removeItem(storageKey);
      navigate(`/studio/${scene.id}`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Confirmation refused");
    } finally {
      setBusy(false);
    }
  }, [busy, saveNow, storageKey, navigate, onClose, isCurrent]);
  useShortcut({
    id: "breakdown-confirm",
    label: "Draft blockout",
    key: "mod+enter",
    run: confirm,
    enabled: () => step === 2 && !busy && breakdown?.status === "draft",
  });
  const empty = async () => {
    if (!projectId) {
      setError("Choose a project for the scene");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest(
        "POST",
        `/api/projects/${projectId}/scenes`,
        {
          title: brief.trim().slice(0, 80) || "Untitled scene",
          ...(fixed ? { bounds: dimensions } : {}),
        },
      );
      const scene = (await res.json()) as Scene;
      if (!mounted.current || !isCurrent()) return;
      navigate(`/studio/${scene.id}`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create scene");
    } finally {
      setBusy(false);
    }
  };
  const upload = async (files: File[]) => {
    if (files.length + references.length > 6) {
      setError("Choose up to six reference images");
      return;
    }
    setUploading(true);
    setError("");
    try {
      const keys: string[] = [];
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
          headers: { "Content-Type": file.type },
          body: file,
        });
        if (!res.ok) throw new Error(`Upload failed: ${res.status}`);
        keys.push((await res.json()).key);
      }
      setReferences((values) => [...values, ...keys]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };
  const active = hover === null ? null : breakdown?.rows[hover]?.source;
  let summary;
  try {
    summary = breakdown
      ? breakdownSummary(breakdown.rows, breakdown.fixedDimensions)
      : null;
  } catch {
    summary = null;
  }
  const editRow = (index: number, patch: Partial<BreakdownRow>) => {
    if (!breakdown) return;
    change({
      ...breakdown,
      rows: breakdown.rows.map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    });
  };
  return (
    <div className="py-5 space-y-5 text-xs font-mono">
      <nav className="flex gap-6 border-b pb-3" aria-label="New scene steps">
        {["Brief", "Breakdown", "Confirm"].map((name, i) => (
          <span
            key={name}
            className={step === i ? "text-primary" : "text-muted-foreground"}
          >
            {i + 1} / {name}
          </span>
        ))}
      </nav>
      {priceQuery.isError && step !== 2 && (
        <div role="alert" className="border border-destructive p-3">
          Breakdown price unavailable. Retry before starting a model call.
          <Button variant="outline" disabled={priceQuery.isFetching} onClick={() => void priceQuery.refetch()}>Retry price</Button>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="border border-destructive p-3 whitespace-pre-wrap break-words"
        >
          {error}
          {closeRefused && <Button variant="outline" onClick={onClose}>Discard unsaved edits and close</Button>}
        </div>
      )}
      {step === 0 && (
        <>
          <label className="block">
            Project
            <select
              className="block w-full border bg-background p-2"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">Choose a project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Design brief or script page
            <Textarea
              className="min-h-40 mt-2"
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              placeholder="INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage under a floating ring truss…"
            />
          </label>
          <label className="block">
            Discipline
            <select
              className="block w-full border bg-background p-2"
              value={discipline}
              onChange={(e) => setDiscipline(e.target.value as Discipline)}
            >
              {disciplineSchema.options.map((d) => (
                <option key={d} value={d}>
                  {d[0].toUpperCase() + d.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <div
            className="border border-dashed p-4"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void upload(Array.from(e.dataTransfer.files));
            }}
          >
            <label>
              Reference images · {references.length}/6
              <input
                className="block my-2"
                type="file"
                multiple
                accept={REFERENCE_IMAGE_TYPES.join(",")}
                disabled={uploading || references.length >= 6}
                onChange={(e) => void upload(Array.from(e.target.files ?? []))}
              />
            </label>
            {uploading && <p role="status">Uploading images…</p>}
            {references.map((key, i) => (
              <div key={key} className="flex items-center gap-3">
                <img
                  alt={`Reference ${i + 1}`}
                  className="h-12 w-12 object-cover"
                  src={`/api/assets/${key}`}
                />
                <span>Reference {i + 1}</span>
                <button
                  className="underline"
                  onClick={() =>
                    setReferences((keys) => keys.filter((k) => k !== key))
                  }
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={fixed}
              onChange={(e) => setFixed(e.target.checked)}
            />
            Fixed dimensions
          </label>
          {fixed && (
            <div className="grid grid-cols-3 gap-3">
              {(["width", "depth", "height"] as const).map((axis) => (
                <label key={axis}>
                  {axis} ({units === 'imperial' ? 'ft & in' : 'm'})
                  <LengthInput aria-label={`Scene ${axis}`} min={0.1} value={dimensions[axis]} onCommit={v => setDimensions({ ...dimensions, [axis]:v })} />
                </label>
              ))}
            </div>
          )}
          <details className="border p-3">
            <summary>Advanced · whole-scene parameters</summary>
            <WholeSceneParameters value={parameters} />
          </details>
          {price && !priceQuery.isError ? (
            <div data-testid="breakdown-price">
              <CostLine state="known" amount={price.credits} unit={price.unit} />
              <p className="text-xs text-muted-foreground">
                ${price.usd.toFixed(2)} · one model call ({price.model.split("/").pop()}) · about{" "}
                {price.minutes} min
              </p>
              {price.imagesNote && (
                <p className="text-xs text-muted-foreground" data-testid="images-note">
                  {price.imagesNote}
                </p>
              )}
            </div>
          ) : (
            <CostLine state={priceQuery.isError ? "unavailable" : "estimating"} unavailableReason="price could not be read" />
          )}
          <Button
            disabled={busy || uploading || !brief.trim() || !priceReady}
            onClick={() => void start()}
          >
            Start breakdown
          </Button>
        </>
      )}
      {step === 1 && (
        <>
          {busy || breakdown?.status === "working" ? (
            <p role="status">Working · extracting scene elements…</p>
          ) : breakdown?.status === "draft" ? (
            <>
              <div className="flex items-center justify-between">
                <span>
                  {saving
                    ? "Saving edits…"
                    : "Draft breakdown · every cell is editable"}
                </span>
                <span>{summary?.elementCount ?? 0} elements</span>
              </div>
              <div className="grid sm:grid-cols-4 gap-3">
                {(["period", "mood"] as const).map((key) => (
                  <label key={key}>
                    {key}
                    <Input
                      value={breakdown.header[key]}
                      onChange={(e) =>
                        change({
                          ...breakdown,
                          header: {
                            ...breakdown.header,
                            [key]: e.target.value,
                          },
                        })
                      }
                    />
                  </label>
                ))}
                <label>
                  Palette
                  <Input
                    value={breakdown.header.palette.join(", ")}
                    onChange={(e) =>
                      change({
                        ...breakdown,
                        header: {
                          ...breakdown.header,
                          palette: e.target.value
                            .split(",")
                            .map((v) => v.trim())
                            .filter(Boolean),
                        },
                      })
                    }
                  />
                  <div className="flex gap-1 mt-1">
                    {breakdown.header.palette.map((colour, i) => (
                      <span
                        key={i}
                        className="h-3 w-3 border"
                        style={{ backgroundColor: colour }}
                      />
                    ))}
                  </div>
                </label>
                <label>
                  Performers
                  <Input
                    type="number"
                    min="0"
                    value={breakdown.header.performerCount}
                    onChange={(e) =>
                      change({
                        ...breakdown,
                        header: {
                          ...breakdown.header,
                          performerCount: e.target.valueAsNumber,
                        },
                      })
                    }
                  />
                </label>
              </div>
              <div className="grid lg:grid-cols-[1fr_3fr] gap-4">
                <div role="region" aria-label="Brief source" className="border p-3 whitespace-pre-wrap leading-6">
                  {active ? (
                    <>
                      {brief.slice(0, active.start)}
                      <mark className="bg-primary/15 text-foreground">{brief.slice(active.start, active.end)}</mark>
                      {brief.slice(active.end)}
                    </>
                  ) : (
                    brief
                  )}
                </div>
                <div role="region" aria-label="Breakdown elements" tabIndex={0} className="overflow-x-auto">
                  <table className="w-full min-w-[56rem] border-collapse text-left">
                    <thead>
                      <tr>
                        {[
                          "Element",
                          "Type",
                          "Qty",
                          units === "imperial" ? "Size (ft & in)" : "Size (metres)",
                          "Material",
                          "Source",
                        ].map((h) => (
                          <th className="border-b p-2" key={h}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {breakdown.rows.map((row, i) => (
                        <tr
                          key={i}
                          className="border-b"
                          onMouseEnter={() => setHover(i)}
                          onMouseLeave={(event) => { if (!event.currentTarget.contains(document.activeElement)) setHover(null); }}
                          onFocus={() => setHover(i)}
                          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setHover(null); }}
                        >
                          <td>
                            <Input
                              aria-label={`Element ${i + 1}`}
                              className="min-w-32"
                              value={row.element}
                              onChange={(e) =>
                                editRow(i, { element: e.target.value })
                              }
                            />
                          </td>
                          <td>
                            <select
                              aria-label={`Type ${i + 1}`}
                              className="bg-background border p-1"
                              value={row.type}
                              onChange={(e) =>
                                editRow(i, {
                                  type: e.target.value as BreakdownRow["type"],
                                })
                              }
                            >
                              {["set", "prop", "light", "people"].map((t) => (
                                <option key={t}>{t}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <Input
                              aria-label={`Quantity ${i + 1}`}
                              className="w-16"
                              type="number"
                              min="1"
                              value={row.quantity}
                              onChange={(e) =>
                                editRow(i, { quantity: e.target.valueAsNumber })
                              }
                            />
                          </td>
                          <td>
                            {(["width", "depth", "height"] as const).map(
                              (axis) => (
                                <label
                                  key={axis}
                                  className="inline-flex items-center"
                                >
                                  <span className="sr-only">{axis}</span>
                                  <LengthInput aria-label={`${axis} ${i + 1}`} className="w-32" min={0.01} value={row.size[axis]} onCommit={v => editRow(i, {size:{...row.size,[axis]:v}})} />
                                  <span className="text-muted-foreground mr-1 whitespace-nowrap">
                                    {formatLength(row.size[axis])}
                                  </span>
                                </label>
                              ),
                            )}
                          </td>
                          <td>
                            <Input
                              aria-label={`Material ${i + 1}`}
                              className="min-w-28"
                              value={row.material}
                              onChange={(e) =>
                                editRow(i, { material: e.target.value })
                              }
                            />
                          </td>
                          <td>
                            <Input
                              aria-label={`Source ${i + 1}`}
                              className="min-w-40"
                              value={row.sourcePhrase ?? ""}
                              onChange={(e) =>
                                editRow(i, {
                                  sourcePhrase: e.target.value || null,
                                })
                              }
                            />
                            {row.assumed && (
                              <span className="text-amber-500">assumed</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <Button
                disabled={saving}
                onClick={async () => {
                  if (await saveNow()) setStep(2);
                }}
              >
                Review confirmation
              </Button>
            </>
          ) : (
            <div data-testid="breakdown-failed" className="space-y-3">
              <p>No breakdown available. {breakdown?.error}</p>
              <p className="text-sm text-muted-foreground">
                Nothing was added to a scene. A model or validation failure can be
                retried as is; a brief that is too short needs editing first.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <Button variant="outline" onClick={() => setStep(0)}>
                  Edit brief and retry
                </Button>
                {breakdown?.status === "failed" && (
                  <Button disabled={busy || !priceReady} onClick={() => void retry()} data-testid="button-retry-breakdown">
                    Retry this brief
                    {price ? ` · ${price.credits} ${price.unit}` : ""}
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
      {step === 2 && breakdown && (
        <>
          <h2 className="font-serif text-2xl">Confirm blockout</h2>
          <p>
            {summary?.elementCount ?? 0} elements · footprint{" "}
            {formatLength(summary?.width ?? 0)} ×{" "}
            {formatLength(summary?.depth ?? 0)} · height{" "}
            {formatLength(summary?.height ?? 0)}
          </p>
          <p className="text-muted-foreground">
            One measured box per unit. Materials and confirmed dimensions are
            retained. No meshes are generated.
          </p>
          {/* Confirm makes no model call: boxes are validated and saved. */}
          <CostLine state="known" amount={0} unit={price?.unit ?? "credits"} />
          <p>Time estimate · under a minute · validation and save only, no model call</p>
          <div className="flex flex-col sm:flex-row gap-3">
            <Button variant="outline" onClick={() => setStep(1)}>
              Back to breakdown
            </Button>
            <Button disabled={busy || saving} onClick={() => void confirm()}>
              {busy ? "Saving blockout…" : "Draft blockout"}{" "}
              <kbd className="ml-3">⌘↵</kbd>
            </Button>
          </div>
        </>
      )}
      <footer className="border-t pt-4 flex flex-col sm:flex-row gap-3 sm:justify-between sm:items-center">
        <span className="text-muted-foreground">
          No model call for an empty scene
        </span>
        <Button variant="outline" disabled={busy} onClick={() => void empty()}>
          Create empty scene
        </Button>
      </footer>
    </div>
  );
}
