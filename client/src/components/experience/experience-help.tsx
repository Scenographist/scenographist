import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { HELP_TOPICS, helpTopic, nextExperienceStep, searchExperienceHelp, type HelpContext, type HelpTopic } from './experience-help-content';

const SECTIONS = ['Plan', 'Journey', 'AV'] as const;

/**
 * Find an existing control by its visible label. Help never performs the
 * action itself: it reveals and focuses the control so the designer acts.
 */
function findControl(label: string): HTMLElement | null {
  const candidates = Array.from(document.querySelectorAll<HTMLElement>('button, summary, select, input, [role="button"]'));
  return candidates.find(el => !el.closest('[data-experience-help]') && (el.getAttribute('aria-label') === label || el.textContent?.trim() === label)) ?? null;
}

// Named by topic, never by the control's own label: a name such as “Show Draw
// zone” would collide with “Draw zone” for assistive technology and for
// substring locators in existing tests.
function Topic({ topic, canEdit, onShow, headingLevel = 3 }: { topic: HelpTopic; canEdit: boolean; onShow: (topic: HelpTopic, trigger: HTMLElement) => void; headingLevel?: 3 | 4 }) {
  const Heading = `h${headingLevel}` as 'h3' | 'h4', heading = useId();
  const steps = canEdit ? topic.steps : undefined;
  return <article aria-labelledby={heading} data-help-topic={topic.id} className="space-y-1 border-t pt-2">
    <Heading id={heading} className="font-semibold">{topic.title}</Heading>
    <p>{topic.body}</p>
    {steps && <ol className="list-decimal space-y-1 pl-5">{steps.map(step => <li key={step}>{step}</li>)}</ol>}
    {!canEdit && topic.viewOnly && <p>{topic.viewOnly}</p>}
    {topic.advanced && <details><summary className="cursor-pointer focus-visible:outline focus-visible:outline-2">More about {topic.title.toLocaleLowerCase()}</summary><p className="pt-1">{topic.advanced}</p></details>}
    {topic.control && (canEdit || !topic.steps) && <Button type="button" size="sm" variant="outline" className="h-auto min-h-9 whitespace-normal text-left" data-control={topic.control} onClick={e => onShow(topic, e.currentTarget)}>Show control for {topic.title}</Button>}
  </article>;
}

/**
 * Experience Studio help (#362). Inline, not an overlay, so it never covers
 * Plan controls; native disclosures keep it keyboard- and touch-operable
 * without hover. It reads the plan only to pick the next step.
 */
export function ExperienceHelp({ plan, zoneId = null, stopId = null, avSaved = false, canEdit, defaultOpen }: HelpContext & { canEdit: boolean; defaultOpen?: boolean }) {
  const [query, setQuery] = useState(''), [notice, setNotice] = useState('');
  // Initial state only: placing the first zone must not collapse help mid-read.
  // Without a plan, help stays a closed summary so ordinary Blockout is unchanged.
  const [initiallyOpen] = useState(() => defaultOpen ?? (!!plan && !plan.zones.length));
  // Content is rendered only while open: a collapsed help adds no text to the page,
  // so it cannot collide with the labels it quotes (for people or for locators).
  const [open, setOpen] = useState(initiallyOpen);
  const hadPlan = useRef(!!plan);
  useEffect(() => {
    // Choosing a preset is the empty-plan dead end (#362): open once, there.
    if (!hadPlan.current && plan && !plan.zones.length && root.current) root.current.open = true;
    hadPlan.current = !!plan;
  }, [!!plan]);
  const root = useRef<HTMLDetailsElement>(null), summary = useRef<HTMLElement>(null);
  const title = useId(), searchId = useId(), resultsId = useId();
  const next = helpTopic(nextExperienceStep({ plan, zoneId, stopId }));
  const results = query.trim() ? searchExperienceHelp(query) : null;
  // A control disabled only while a planning write settles (its panel is
  // aria-busy) is about to be usable: the scene can show the new plan before the
  // write's reply clears the busy state. Wait for that instead of reporting it
  // unavailable, and move focus only if the designer has not moved it since.
  const waiting = useRef<MutationObserver | null>(null);
  useEffect(() => () => waiting.current?.disconnect(), []);
  const show = (topic: HelpTopic, trigger: HTMLElement) => {
    waiting.current?.disconnect(); waiting.current = null;
    const control = topic.control ? findControl(topic.control) : null;
    const busy = control?.matches(':disabled') ? control.closest<HTMLElement>('[aria-busy="true"]') : null;
    if (busy) {
      setNotice(`Saving the plan. Focus moves to “${topic.control}” when it is ready.`);
      const observer = waiting.current = new MutationObserver(() => {
        if (busy.getAttribute('aria-busy') === 'true') return;
        observer.disconnect();
        if (waiting.current !== observer) return;
        waiting.current = null;
        if (document.activeElement === trigger) show(topic, trigger);
        else setNotice('');
      });
      observer.observe(busy, { attributes: true, attributeFilter: ['aria-busy'] });
      trigger.focus();
      return;
    }
    if (!control || control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true') {
      setNotice(`“${topic.control}” is not available right now. ${!plan ? 'Choose a Planning preset first.' : !plan.zones.length ? 'Place a zone first.' : ''}`.trim());
      trigger.focus();
      return;
    }
    for (let d = control.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
    setNotice('');
    control.scrollIntoView?.({ block: 'nearest' });
    control.focus();
  };
  const close = () => { if (root.current) root.current.open = false; summary.current?.focus(); };
  return <details ref={root} data-experience-help open={initiallyOpen} onToggle={e => setOpen(e.currentTarget.open)} className="shrink-0 border-b px-3 py-2 text-xs font-mono"
    onKeyDown={e => { if (e.key === 'Escape' && root.current?.open && e.target !== summary.current) { e.stopPropagation(); close(); } }}>
    <summary ref={summary} className="cursor-pointer focus-visible:outline focus-visible:outline-2"><span id={title}>Experience help</span></summary>
    {open && <section aria-labelledby={title} className="max-h-[50vh] space-y-3 overflow-y-auto pt-2 [overflow-wrap:anywhere]">
      <p className="text-muted-foreground">Reading help does not change the plan, the selection or your credits.</p>
      <div aria-label="Next step" role="group" className="rounded border p-2">
        <p className="font-semibold">Next step</p>
        <Topic topic={next} canEdit={canEdit} onShow={show} headingLevel={4} />
      </div>
      {notice && <p role="status">{notice}</p>}
      <label htmlFor={searchId} className="block">Search Experience help</label>
      <input id={searchId} type="search" aria-controls={resultsId} className="w-full min-w-0 rounded border bg-background px-2 py-1" value={query} onChange={e => setQuery(e.target.value)} placeholder="route, throw distance, undo…" />
      <div id={resultsId} aria-live="polite">
        {results ? <>
          <p>{results.length ? `${results.length} matching topic${results.length === 1 ? '' : 's'}` : 'No matching topics. Try zone, route, stop, screen or lens.'}</p>
          {results.map(topic => <Topic key={topic.id} topic={topic} canEdit={canEdit} onShow={show} />)}
        </> : SECTIONS.map(section => <details key={section} open={section === 'AV' ? !avSaved : section === 'Plan'}>
          <summary className="cursor-pointer focus-visible:outline focus-visible:outline-2">{section} help</summary>
          <div className="space-y-2 pt-1">{HELP_TOPICS.filter(t => t.section === section).map(topic => <Topic key={topic.id} topic={topic} canEdit={canEdit} onShow={show} />)}</div>
        </details>)}
      </div>
      <Button type="button" size="sm" variant="ghost" onClick={close}>Close help</Button>
    </section>}
  </details>;
}
