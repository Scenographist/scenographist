import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import '@shared/registrations';
import { applyOps, type Scene } from '@shared/scene';
import { experienceOp, newExperience } from '@shared/lens/experience/saved';
import { savedPreset } from '../../../../tests/fixtures/experience/saved-preset';
import { avScene } from '../../../../tests/fixtures/experience/av';
import { BlockoutWorkspace } from '../studio/blockout';
import { ExperienceHelp } from './experience-help';
import { HELP_TOPICS } from './experience-help-content';

vi.mock('../studio/viewport', () => ({ Viewport: () => <div>Plan viewport</div> }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The real Blockout workspace, which mounts ExperienceHelp above the Plan workspace. */
function mount({ empty = false, withPlan = true } = {}) {
  let server = avScene();
  if (!withPlan) delete server.settings['lens-experience'];
  else server.settings = { ...server.settings, ...applyOps(server, [experienceOp(empty ? newExperience(server, 'experiential') : savedPreset(server))]).settings };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }), fetch = vi.fn(async () => Response.json(server));
  client.setQueryData(['/api/scenes', server.id], server);
  vi.stubGlobal('fetch', fetch);
  const edits: unknown[] = [];
  function Harness() {
    const { data } = useQuery<Scene>({ queryKey: ['/api/scenes', server.id], enabled: false });
    const [selected, setSelected] = useState<string[]>([]);
    return <BlockoutWorkspace scene={data!} selected={selected} onSelect={id => setSelected([id])} tool="select" disabled={false} assetUrl={k => k} onDress={() => {}} onEdit={ops => edits.push(ops)} />;
  }
  render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
  return { fetch, edits, server };
}
const help = () => document.querySelector<HTMLDetailsElement>('[data-experience-help]')!;
const summary = () => help().querySelector('summary')!;
/** Content renders on the native toggle event, as in a browser. */
async function openHelp() {
  help().open = true;
  await screen.findByRole('searchbox', { name: 'Search Experience help' });
}

it('opens on an empty plan at the first-zone step and reveals the existing enabled Draw zone action without using it', () => {
  const h = mount({ empty: true });
  expect(help().open).toBe(true);
  const next = within(screen.getByRole('group', { name: 'Next step' }));
  expect(next.getByRole('heading', { name: 'Place your first zone' })).toBeTruthy();
  expect(next.getByText(/Planning preset/)).toBeTruthy();
  fireEvent.click(next.getByRole('button', { name: 'Show control for Place your first zone' }));
  const draw = screen.getByRole('button', { name: 'Draw zone' });
  expect(document.activeElement).toBe(draw);
  expect(draw.closest('details')!.open).toBe(true);
  expect(draw.getAttribute('aria-pressed')).toBe('false');
  expect(h.fetch).not.toHaveBeenCalled(); expect(h.edits).toEqual([]);
});

it('says why Draw zone is not reachable before a preset exists, and keeps focus on the help action', async () => {
  mount({ withPlan: false });
  await openHelp();
  const show = within(screen.getByRole('group', { name: 'Next step' })).getByRole('button', { name: 'Show control for Place your first zone' });
  fireEvent.click(show);
  expect(within(help()).getByRole('status').textContent).toBe('“Draw zone” is not available right now. Choose a Planning preset first.');
  expect(document.activeElement).toBe(show);
});

it('waits for a busy planning write and then focuses the control, unless focus moved meanwhile', async () => {
  const plan = newExperience({ bounds: { width: 20, depth: 20, height: 8 } }, 'experiential');
  const Panel = ({ busy }: { busy: boolean }) => <div aria-busy={busy}><button type="button" disabled={busy}>Draw zone</button></div>;
  const { rerender } = render(<><Panel busy /><ExperienceHelp plan={plan} canEdit /></>);
  const show = () => within(screen.getByRole('group', { name: 'Next step' })).getByRole('button', { name: 'Show control for Place your first zone' });
  show().focus(); fireEvent.click(show());
  expect(within(help()).getByRole('status').textContent).toBe('Saving the plan. Focus moves to “Draw zone” when it is ready.');
  expect(document.activeElement).toBe(show());
  rerender(<><Panel busy={false} /><ExperienceHelp plan={plan} canEdit /></>);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Draw zone' })));
  expect(within(help()).queryByRole('status')).toBeNull();

  rerender(<><Panel busy /><ExperienceHelp plan={plan} canEdit /></>);
  show().focus(); fireEvent.click(show());
  screen.getByRole('searchbox', { name: 'Search Experience help' }).focus();
  rerender(<><Panel busy={false} /><ExperienceHelp plan={plan} canEdit /></>);
  await waitFor(() => expect(within(help()).queryByRole('status')).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search Experience help' }));
});

it('moves the next step on as the plan fills, without collapsing help', () => {
  const { rerender } = render(<ExperienceHelp plan={newExperience({ bounds: { width: 20, depth: 20, height: 8 } }, 'experiential')} canEdit />);
  expect(help().open).toBe(true);
  const plan = savedPreset(avScene());
  rerender(<ExperienceHelp plan={{ ...plan, routes: [] }} canEdit />);
  expect(help().open).toBe(true);
  expect(within(screen.getByRole('group', { name: 'Next step' })).getByRole('heading', { name: 'Add a stop' })).toBeTruthy();
  rerender(<ExperienceHelp plan={plan} zoneId={plan.zones[0].id} stopId={null} canEdit />);
  expect(within(screen.getByRole('group', { name: 'Next step' })).getByRole('heading', { name: 'A zone with no matching stop' })).toBeTruthy();
  rerender(<ExperienceHelp plan={{ ...plan, zones: [], routes: [] }} canEdit />);
  expect(within(screen.getByRole('group', { name: 'Next step' })).getByRole('heading', { name: 'Place your first zone' })).toBeTruthy();
});

it('is collapsed on a populated plan, expands AV until an AV setup is saved, and keeps advanced AV behind a disclosure', async () => {
  const plan = savedPreset(avScene());
  render(<ExperienceHelp plan={plan} canEdit />);
  expect(help().open).toBe(false);
  // Collapsed help adds only its summary: none of the labels it quotes are on the page.
  expect(help().textContent).toBe('Experience help');
  await openHelp();
  const av = () => Array.from(help().querySelectorAll('details')).find(d => d.querySelector('summary')?.textContent === 'AV help')!;
  expect(av().open).toBe(true);
  const more = within(av()).getByText('More about throw ratio and throw distance').closest('details')!;
  expect(more.open).toBe(false);
  cleanup();
  render(<ExperienceHelp plan={plan} avSaved canEdit />);
  await openHelp();
  expect(av().open).toBe(false);
});

it('searches synonyms to one topic, maps throw distance to the AV inspector and says when nothing matches', () => {
  render(<ExperienceHelp plan={null} canEdit defaultOpen />);
  const search = screen.getByRole('searchbox', { name: 'Search Experience help' });
  fireEvent.change(search, { target: { value: 'tour' } });
  expect(help().querySelector('[data-help-topic]:not([role=group] *)')!.getAttribute('data-help-topic')).toBe('journey');
  fireEvent.change(search, { target: { value: 'throw distance' } });
  const first = Array.from(help().querySelectorAll('[data-help-topic]')).filter(n => !n.closest('[role=group]'))[0] as HTMLElement;
  expect(first.dataset.helpTopic).toBe('av-throw');
  expect(within(first).getByRole('button', { name: 'Show control for Throw ratio and throw distance' })).toBeTruthy();
  fireEvent.change(search, { target: { value: 'xyzzy' } });
  expect(screen.getByText(/No matching topics/)).toBeTruthy();
});

it('returns focus to the help summary on Close help and on Escape', async () => {
  render(<ExperienceHelp plan={null} canEdit defaultOpen />);
  fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
  expect(help().open).toBe(false); expect(document.activeElement).toBe(summary());
  await openHelp();
  const search = screen.getByRole('searchbox', { name: 'Search Experience help' }); search.focus();
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(help().open).toBe(false); expect(document.activeElement).toBe(summary());
});

it('keeps the active journey selection while help is read, searched and closed', async () => {
  mount();
  const stop = document.querySelector<HTMLButtonElement>('[data-journey-stop="stop-return"]')!;
  fireEvent.click(stop);
  const status = screen.getByTestId('journey-selection').textContent;
  await openHelp();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search Experience help' }), { target: { value: 'reorder' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
  expect(screen.getByTestId('journey-selection').textContent).toBe(status);
  expect(stop.getAttribute('aria-pressed')).toBe('true');
});

it('gives a view-only reader no edit instruction or edit action', () => {
  render(<ExperienceHelp plan={null} canEdit={false} defaultOpen />);
  const text = help().textContent!;
  for (const topic of HELP_TOPICS) for (const step of topic.steps ?? []) expect(text, topic.id).not.toContain(step);
  expect(text).toContain('Ask an editor of this project to place zones.');
  for (const button of within(help()).queryAllByRole('button', { name: /^Show control/ })) expect(button.dataset.control).not.toMatch(/Draw|Undo/);
});

it('never calls the network while help is opened, searched or used to show a control', async () => {
  const h = mount();
  await openHelp();
  for (const word of ['journey', 'throw distance', 'undo', 'generate']) fireEvent.change(screen.getByRole('searchbox', { name: 'Search Experience help' }), { target: { value: word } });
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search Experience help' }), { target: { value: '' } });
  for (const button of within(help()).queryAllByRole('button', { name: /^Show control/ })) await act(async () => { fireEvent.click(button); });
  await waitFor(() => expect(h.fetch).not.toHaveBeenCalled());
  expect(h.edits).toEqual([]);
});

it('stays a closed summary on a scene without a plan and opens once when a preset creates an empty plan', async () => {
  const { rerender } = render(<ExperienceHelp plan={null} canEdit />);
  expect(help().open).toBe(false);
  const empty = newExperience({ bounds: { width: 20, depth: 20, height: 8 } }, 'experiential');
  rerender(<ExperienceHelp plan={empty} canEdit />);
  expect(help().open).toBe(true);
  fireEvent.click(await screen.findByRole('button', { name: 'Close help' }));
  rerender(<ExperienceHelp plan={{ ...empty, zones: [] }} canEdit />);
  expect(help().open).toBe(false);
});

it('has no axe naming or structure violations with every disclosure open, and exposes its names in the accessibility tree', async () => {
  const { default: axe } = await import('axe-core');
  render(<main><ExperienceHelp plan={null} canEdit defaultOpen /></main>);
  help().querySelectorAll('details').forEach(d => { d.open = true; });
  const result = await axe.run(help(), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }, rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)).toEqual([]);
  expect(screen.getByRole('region', { name: 'Experience help' })).toBeTruthy();
  expect(screen.getByRole('group', { name: 'Next step' })).toBeTruthy();
  expect(screen.getByRole('searchbox', { name: 'Search Experience help' })).toBeTruthy();
  for (const section of ['Plan help', 'Journey help', 'AV help']) expect(screen.getByText(section).tagName).toBe('SUMMARY');
  // Keyboard: summaries are native disclosure buttons; every Show action is a real button.
  for (const button of within(help()).getAllByRole('button', { name: /^Show control for / })) expect(button.tagName).toBe('BUTTON');
});

it('names no help button after an existing Experience control, so neither people nor substring locators confuse the two', () => {
  mount({ empty: true });
  const controls = Array.from(new Set(HELP_TOPICS.flatMap(t => t.control ? [t.control] : [])));
  const names = within(help()).getAllByRole('button').map(b => (b.getAttribute('aria-label') ?? b.textContent ?? '').toLocaleLowerCase());
  for (const control of controls) {
    expect(names.filter(n => n.includes(control.toLocaleLowerCase())), control).toEqual([]);
    // The real control stays the only button with that name outside help.
    // Zones and venue checks is a <summary> and Journey route a <select>; the rest are buttons.
    if (!['Zones and venue checks', 'Journey route'].includes(control)) expect(screen.getAllByRole('button', { name: control }), control).toHaveLength(1);
  }
});
