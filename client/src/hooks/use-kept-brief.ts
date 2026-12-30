import { useCallback, useEffect, useRef, useState } from "react";
import {
  holdsWork, joined, keepBrief, keepTypedBrief, onKeptBriefElsewhere, onKeptBriefUsed, onKeptBriefWritten, onKeptProjectMade, readKeptBrief, says, type BriefContent, type KeptBrief,
} from "@/lib/kept-brief";
import { normalizeFields, type BriefFields } from "@shared/brief-draft";

/** When a draft was kept: the time today, with the date on any other day. */
const keptTime = (iso: string) => {
  const at = new Date(iso);
  return at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : at.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};
/** Every word of it, the names of its pictures too, so any change is one to keep. */
const typedIn = (one: BriefContent) => JSON.stringify([says(one), one.references.map(({ name, key, projectId }) => [name, key, projectId])]);
/** What a clear can take away. */
const worth = (one: BriefContent) => JSON.stringify([one.brief, one.references.map(({ ref }) => ref), Object.entries(normalizeFields(one.fields ?? {})).sort()]);
const nothing = ({ discipline }: BriefContent): BriefContent => ({ brief: "", discipline, references: [], projectId: "", newName: null });

/**
 * The one draft this account keeps on this device, for each form that writes it:
 * Scenes and New scene. A change is kept at once and the other form on the page
 * follows it. Another tab, a full or blocked storage and a draft that is not this
 * form's own are said, and nothing of theirs is replaced by a form that never held it.
 */
export function useKeptBrief(accountId: string | undefined, opened: KeptBrief | null, { content, open, follow = false, apart: opensApart = false, take }: {
  /** What the draft says when this form writes it, with all the form does not show. */
  content: BriefContent;
  /** Whether Scenes shows its brief; left as it is by a form that is not on Scenes. */
  open?: boolean;
  /** While empty, show a draft that is written elsewhere. */
  follow?: boolean;
  /** Opened with something else, such as a project message or a recipe: it is not written to the draft. */
  apart?: boolean;
  /** Show this instead. `another`: a reply about the earlier text is not for this one. `own`: it is this form's own text, cleared, brought back or used. */
  take: (next: BriefContent, another: boolean, own?: boolean) => void;
}) {
  const full = holdsWork(content), typed = typedIn(content), link = JSON.stringify(content.base);
  const [keptAt, setKeptAt] = useState<string | null>(opened?.savedAt ?? null);
  // Another tab of this account holds one draft with this one: its text took this one's place.
  const [replaced, setReplaced] = useState(false);
  // A draft this form never held has the one place.
  const [other, setOther] = useState(() => !opened && !!readKeptBrief(accountId));
  // Clear is one press from losing a long text, so it can be taken back until something new is written.
  const [cleared, setCleared] = useState<{ back: BriefContent; after: string } | null>(null);
  const [filled, setFilled] = useState(0);
  // Counts what was shown from elsewhere. A render from before the last of it is behind: it is not an edit.
  const shows = useRef(0), [shown, setShown] = useState(0);
  const apart = useRef(opensApart), mine = useRef(!!opened);
  // Shown from another tab and not changed here: it goes on following that tab.
  const borrowed = useRef(false);
  const last = useRef({ content, typed, link, open, full, filled, savedAt: opened?.savedAt ?? new Date().toISOString() });
  const now = useRef({ content, open, take, cleared });
  now.current = { content, open, take, cleared };
  /** The details a save brought back from the draft it was saved over. */
  const brought = useRef<BriefFields>();
  const write = (savedAt: string, was: BriefContent | null) => {
    const { content, open } = now.current;
    const ok = keepTypedBrief(accountId, { ...content, open: open ?? readKeptBrief(accountId)?.open ?? true, savedAt }, was);
    apart.current = false;
    mine.current = holdsWork(content);
    setKeptAt(ok ? savedAt : null);
    setReplaced(false);
    setOther(false);
    return ok;
  };
  useEffect(() => {
    if (shown !== shows.current) return;
    const was = last.current, refilled = filled !== was.filled, changed = typed !== was.typed;
    if (!refilled && !changed && link === was.link && open === was.open) return;
    // Showing or hiding the brief, or saving it, does not make its text any newer.
    const savedAt = changed && !refilled ? new Date().toISOString() : was.savedAt;
    last.current = { content, typed, link, open, full, filled, savedAt };
    if (changed) borrowed.current = false;
    if (refilled || apart.current) return;
    if (!mine.current) {
      if (!full) return;
      if (readKeptBrief(accountId)) return setOther(true);
    } else {
      // Only an edit takes the draft back from another tab, and a clear here is not one of another tab's text.
      const edited = changed && full && !cleared && (content.fields === was.content.fields || content.fields !== brought.current);
      if (replaced ? !edited : !full && !was.full) {
        if (!full) { mine.current = false; setReplaced(false); }
        return;
      }
    }
    write(savedAt, was.content);
  }, [typed, link, open, filled, shown, accountId]);
  useEffect(() => { if (cleared && worth(content) !== cleared.after) setCleared(null); }, [typed, cleared]);

  /** Show what is stored already. It is not written again. No `savedAt`: what is said of it stays. */
  const show = (next: BriefContent, savedAt: string | null | undefined, another: boolean, own?: boolean) => {
    last.current = { ...last.current, content: next, typed: typedIn(next), link: JSON.stringify(next.base), full: holdsWork(next), savedAt: savedAt ?? last.current.savedAt };
    if (savedAt !== undefined) setKeptAt(savedAt);
    setShown(++shows.current);
    now.current.take(next, another, own);
  };
  const adopt = (kept: KeptBrief, ok: boolean) => {
    mine.current = holdsWork(kept);
    setReplaced(false);
    setOther(false);
    show(kept, ok ? kept.savedAt : null, !mine.current);
  };
  useEffect(() => onKeptBriefWritten(accountId, ({ kept, was, ok }) => {
    // What this form was last told, which can be ahead of what it has rendered while the other one is typed in.
    const { content: here } = last.current, { open } = now.current;
    if (typedIn(here) === typedIn(kept) && JSON.stringify(here.base) === JSON.stringify(kept.base)) return;
    if (apart.current) return setOther(ok && holdsWork(kept));
    // The same brief before this change. Its words are enough where nothing could be stored: the other form was
    // then given only what it shows, so all it did not know stays as it is here.
    const knew = !!was && says(was) === says(here) && JSON.stringify(was.base) === JSON.stringify(here.base);
    const same = holdsWork(here) ? mine.current && !!was && (says(was) === says(here) || ((!ok || !!was.brief.trim()) && was.brief === here.brief)) : follow;
    if (!same) return mine.current ? setReplaced(true) : setOther(true);
    const next = was && !knew && holdsWork(here) ? joined(here, was, kept) : kept;
    adopt(next, ok);
    if (ok && holdsWork(next) && (next !== kept || (open !== undefined && open !== kept.open))) keepBrief(accountId, { ...next, open: open ?? kept.open });
  }), [accountId]);
  // A scene now holds this text (also by a recovered reply). What is stored has been changed for it.
  useEffect(() => onKeptBriefUsed(accountId, (text, left) => {
    const here = now.current.content;
    if (apart.current || here.brief !== text) return;
    const rest = left(here), some = holdsWork(rest);
    mine.current &&= some;
    show(some ? rest : { ...rest, projectId: "", newName: null }, some ? last.current.savedAt : null, true, true);
  }), [accountId]);
  useEffect(() => onKeptProjectMade(accountId, (moved) => {
    // What was last told here can be ahead of what is rendered: the same reply may have used the text.
    const next = apart.current ? null : moved(last.current.content);
    if (next) show(next, undefined, false);
    setCleared((one) => { const back = one && moved(one.back); return back ? { ...one, back } : one; });
  }), [accountId]);
  useEffect(() => onKeptBriefElsewhere(accountId, () => {
    const { content: here, cleared } = now.current, there = readKeptBrief(accountId);
    if (apart.current) return setOther(!!there);
    // What was cleared here can still be brought back, so another draft does not take its place on screen.
    if (!cleared && follow && (borrowed.current || (there && !holdsWork(here)))) {
      borrowed.current = !!there;
      return adopt(there ?? { ...nothing(here), open: true, savedAt: last.current.savedAt }, true);
    }
    if (!holdsWork(here)) return setOther(!!there);
    // The same brief: the draft that tab saved it to is this one's too.
    if (there && says(there) === says(here)) return adopt({ ...there, references: here.references }, true);
    if (mine.current) return setReplaced(true);
    if (there) return setOther(true);
    write(last.current.savedAt, null);
  }), [accountId]);

  return {
    /** Where the words are, in one line; null while there is nothing to say. */
    status: other ? `Another draft is kept on this device${full ? " · this one is not" : ""}` : apart.current || !full ? null
      : replaced ? "Draft not kept · changed in another tab"
      : keptAt ? `Draft kept ${keptTime(keptAt)} · this device` : "Draft not kept · this browser blocks storage or has no room for it",
    /** The status is one to act on: what is here is not kept. */
    unkept: other || replaced || !keptAt,
    /** Another text has the one place. */
    another: other || replaced,
    /** Whether Clear draft would clear it. */
    clearable: full && !apart.current && !other,
    cleared: !!cleared,
    clear: (next = nothing(content)) => {
      setCleared({ back: content, after: worth(next) });
      take(next, true, true);
    },
    undoClear: () => { if (cleared) take(cleared.back, true, true); setCleared(null); },
    /** Keep it now, in an empty place. Nothing in it changes with that. */
    keep: () => write(new Date().toISOString(), content),
    broughtBySave: (fields: BriefFields) => { brought.current = fields; },
    /**
     * The form was filled with something else that has these words, such as a refused request. It goes on with
     * the draft only when the draft has the same words: then that is returned. Undefined when nothing changes.
     */
    refilled: useCallback((words: string): KeptBrief | null | undefined => {
      setFilled((n) => n + 1);
      if (mine.current && now.current.content.brief === words) return undefined;
      const there = readKeptBrief(accountId), same = !!words.trim() && there?.brief === words;
      apart.current = !same;
      mine.current = same;
      setOther(!!there && !same);
      setReplaced(false);
      setKeptAt(same ? there.savedAt : null);
      return same ? there : null;
    }, [accountId]),
  };
}
