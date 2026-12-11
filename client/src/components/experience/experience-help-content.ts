/**
 * Experience Studio help content (#362, #136, #135).
 *
 * Plain-language guidance for Plan, the visitor-journey rail and the AV
 * inspector. Every control named here exists in experience-tools.tsx,
 * journey-rail.tsx or av-inspector.tsx with the same visible label; every
 * number in an example is checked against the shared calculators in
 * experience-help-content.test.ts. Nothing here starts generation, spends
 * credits or writes the scene: it is text plus pure functions.
 */
import type { SavedExperiencePlan } from '@shared/lens/experience/saved';

export type HelpTopicId =
  | 'first-zone' | 'zone-vs-stop' | 'after-placement' | 'undo' | 'saved'
  | 'journey' | 'add-stop' | 'stop-numbering' | 'zone-without-stop' | 'refused-save'
  | 'av-start' | 'av-width' | 'av-viewer' | 'av-throw' | 'av-clearance' | 'av-missing-lens' | 'av-estimate' | 'av-handoff';

export interface HelpTopic {
  id: HelpTopicId;
  section: 'Plan' | 'Journey' | 'AV';
  title: string;
  /** Searchable words a designer might type instead of the title. */
  terms: string[];
  /** Shown to everyone. Never instructs an edit. */
  body: string;
  /** Edit instructions; replaced by viewOnly for people who cannot edit. */
  steps?: string[];
  viewOnly?: string;
  /** Advanced detail kept behind a disclosure. */
  advanced?: string;
  /** Existing control this topic leads to, by its visible label. */
  control?: string;
}

export const FIRST_SUCCESS_STEPS = [
  'Open “Experience / Exhibition planning” above the Plan view.',
  'Set “Planning preset” to Experience (or Exhibition). This only adds an empty plan to this scene; nothing is generated.',
  'Choose “Draw zone”. Click the Plan view at three or more corners, or type X and Z in metres and choose “Add point”.',
  'Type a name such as Entrance, then choose “Finish zone”. Wait for “Planning edit saved”.',
] as const;

/** A three-room walk-through using only supported zone and route fields. */
export const THREE_ROOM_EXAMPLE = {
  zones: [
    { name: 'Entrance', points: [{ x: -8, z: -2 }, { x: -4, z: -2 }, { x: -4, z: 2 }, { x: -8, z: 2 }] },
    { name: 'Gallery', points: [{ x: -2, z: -2 }, { x: 2, z: -2 }, { x: 2, z: 2 }, { x: -2, z: 2 }] },
    { name: 'Exit', points: [{ x: 4, z: -2 }, { x: 8, z: -2 }, { x: 8, z: 2 }, { x: 4, z: 2 }] },
  ],
  route: { name: 'Main tour', targetWidthM: 1.2, points: [{ x: -6, z: 0 }, { x: 0, z: 0 }, { x: 6, z: 0 }] },
} as const;

/** Worked AV numbers. The test recomputes each one with inspectAv. */
export const AV_EXAMPLE = {
  screenWidthM: 4, screenHeightM: 2.25,
  throwRatio: { min: 1.5, max: 2 },
  throwDistanceM: { min: 6, max: 8 },
  diagonalM: 4.589,
} as const;

export const HELP_TOPICS: HelpTopic[] = [
  {
    id: 'first-zone', section: 'Plan', title: 'Place your first zone',
    terms: ['start', 'begin', 'empty plan', 'no zones', 'room', 'area', 'draw', 'polygon', 'first'],
    body: 'A plan starts empty. Your first zone is a named floor area, such as an entrance or a gallery, drawn as an outline in metres on the Plan view.',
    steps: [...FIRST_SUCCESS_STEPS],
    viewOnly: 'You can read this plan but not change it. Ask an editor of this project to place zones.',
    control: 'Draw zone',
  },
  {
    id: 'zone-vs-stop', section: 'Plan', title: 'Zone or journey stop?',
    terms: ['difference', 'zone', 'stop', 'visit', 'area', 'room'],
    body: 'A zone is where something is on the floor. A journey stop is when a visitor reaches a zone on a route. One zone can be visited more than once, so one zone can have several stops.',
  },
  {
    id: 'after-placement', section: 'Plan', title: 'What happens after you place a zone',
    terms: ['result', 'placed', 'finished', 'selection', 'selected', 'where is'],
    body: 'The zone outline appears on the Plan view and its name is listed under “Saved zones” with its zone ID. The rail’s “Zones and venue checks” list shows it; choosing it there marks it “Selected zone” and draws its outline dashed with diagonals.',
    steps: ['Open “Zones and venue checks” in the Visitor journey rail and choose the zone to select it.'],
    viewOnly: 'Choose a zone under “Zones and venue checks” to see it highlighted on the Plan view. Selecting does not change the plan.',
    control: 'Zones and venue checks',
  },
  {
    id: 'undo', section: 'Plan', title: 'Reverse the last edit',
    terms: ['undo', 'revert', 'mistake', 'back', 'redo', 'ctrl z'],
    body: 'Planning edits made in this session can be reversed one at a time. Undo saves the previous plan as a new edit, so it is stored like any other change.',
    steps: ['Choose “Undo planning edit” in the planning panel, or “Undo” in the Visitor journey rail. “Redo” re-applies it.', 'Undo is unavailable after a reload or after someone else changes the scene.'],
    viewOnly: 'Undo is only available to people who can edit this plan.',
    control: 'Undo planning edit',
  },
  {
    id: 'saved', section: 'Plan', title: 'Local draft or saved?',
    terms: ['save', 'saved', 'saving', 'draft', 'pending', 'stored', 'lost'],
    body: 'Points you add while drawing are a local draft: they are only on this screen until you choose Finish. Finish sends the plan to the scene. Only “Planning edit saved” confirms it is stored; “Saving planning edit…” means it is still on its way and “Planning edit not saved” means it was refused.',
  },
  {
    id: 'journey', section: 'Journey', title: 'What the Visitor journey rail is for',
    terms: ['journey', 'route', 'path', 'tour', 'circulation', 'flow', 'rail', 'sequence', 'itinerary', 'walkthrough'],
    body: 'The rail lists the order in which visitors reach zones on one route, numbered from the first stop. It does not move anything on the floor; the Plan view shows where things are, the rail shows in which order they are visited.',
    control: 'Journey route',
  },
  {
    id: 'add-stop', section: 'Journey', title: 'Add a stop',
    terms: ['add stop', 'append', 'new stop', 'route', 'path', 'journey', 'tour', 'stop unavailable', 'disabled'],
    body: 'A stop needs two things: an existing zone and an existing route. Without a zone there is nothing to visit, so stop actions stay unavailable until a zone is placed.',
    steps: ['Place the zones first.', 'Choose “Draw route”, add two or more points from the entrance to the exit and choose “Finish route”. A new route visits every zone that exists, in the order the zones were placed.', 'To add a visit later, use “<route name> append zone” under “Saved routes”.'],
    viewOnly: 'Stops are added by an editor. The rail lists the stops already saved.',
    control: 'Draw route',
  },
  {
    id: 'stop-numbering', section: 'Journey', title: 'Numbering after reordering',
    terms: ['reorder', 'move', 'earlier', 'later', 'order', 'number', 'keyboard', 'alt'],
    body: 'Numbers always run 1, 2, 3 from the first stop of the route. Moving a stop renumbers every stop after the change; the zone names and outlines do not move.',
    steps: ['With the keyboard: focus a stop, Up/Down selects, Alt+Up/Down moves it.', 'Without a keyboard: select a stop, then “Earlier” or “Later” (on wide screens, the arrow buttons beside the stop).'],
    viewOnly: 'Only editors can reorder stops.',
  },
  {
    id: 'zone-without-stop', section: 'Journey', title: 'A zone with no matching stop',
    terms: ['no visit', 'missing stop', 'not on route', 'selected zone has no visit'],
    body: '“Selected zone has no visit on a route” means the zone exists on the floor but no route visits it yet.',
    steps: ['Under “Saved routes”, choose the zone in “<route name> append zone”. It becomes the last stop; move it with Earlier or Later.'],
    viewOnly: 'An editor can add this zone to a route.',
  },
  {
    id: 'refused-save', section: 'Journey', title: 'When a save is refused',
    terms: ['refused', 'error', 'not saved', 'conflict', 'revision changed', 'retry', 'failed'],
    body: '“Planning edit not saved” keeps the plan that is stored; your change is not applied. The message under it gives the reason.',
    steps: ['If the reason says the scene changed, reload the scene, check the current plan and repeat the edit.', 'If it names a missing zone or a blank name, fix that input and try again.'],
    viewOnly: 'Nothing was changed.',
  },
  {
    id: 'av-start', section: 'AV', title: 'Start an AV check',
    terms: ['av', 'audio visual', 'projector', 'screen', 'inspector', 'evidence'],
    body: 'The AV inspector relates one screen, one projector lens and one viewer position that already exist as scene objects. It reports geometry and says which inputs are measured, assumed or missing.',
    steps: ['Choose “AV inspector · evidence and geometry”, or “Inspect selected zone AV” in the rail.', 'For Screen, Projector lens and Viewer eye, pick an object or select it in the scene and choose “Use selection as …”.', 'Choose “Save AV setup”.'],
    viewOnly: 'You can open the AV inspector to read the saved inputs and results.',
    control: 'AV inspector · evidence and geometry',
  },
  {
    id: 'av-width', section: 'AV', title: 'Screen width, not diagonal',
    terms: ['width', 'diagonal', 'screen size', 'inches', 'image width', 'aspect'],
    body: `Screen width is the horizontal image width in metres, taken from the screen object. It is not the diagonal. A ${AV_EXAMPLE.screenWidthM} m × ${AV_EXAMPLE.screenHeightM} m screen has a diagonal of about ${AV_EXAMPLE.diagonalM.toFixed(2)} m; using the diagonal as the width would overstate every throw distance.`,
  },
  {
    id: 'av-viewer', section: 'AV', title: 'Choose a viewer position',
    terms: ['viewer', 'eye', 'audience', 'seat', 'viewing angle', 'sightline'],
    body: 'The viewer eye is the centre of a scene object you choose. Place a small object where a visitor’s eyes would be, at standing or seated eye height, because no eye height is added for you. Try the nearest, farthest and most off-axis positions in turn.',
    advanced: 'Results are straight-line distance to the screen centre, the angle off the screen axis and the horizontal and vertical angles the screen fills. They are not an occlusion, sightline or viewing-quality check.',
  },
  {
    id: 'av-throw', section: 'AV', title: 'Throw ratio and throw distance',
    terms: ['throw', 'throw distance', 'throw ratio', 'lens', 'projector distance', 'how far', 'zoom'],
    body: `Throw distance = screen width × throw ratio. For a ${AV_EXAMPLE.screenWidthM} m wide image and a lens ratio of ${AV_EXAMPLE.throwRatio.min}–${AV_EXAMPLE.throwRatio.max}, the lens sits ${AV_EXAMPLE.throwDistanceM.min}–${AV_EXAMPLE.throwDistanceM.max} m from the screen plane. Enter the ratio range in “Lens minimum ratio” and “Lens maximum ratio”; the results list shows “Throw distance, shortest” and “Throw distance, longest”.`,
    advanced: '“Lens within throw range” is Yes only when the lens is on the screen’s centre axis and its distance to the screen plane is inside that range, ends included. Off-axis lenses show Unavailable: lens shift, offset, keystone and zoom are not modelled.',
    control: 'AV inspector · evidence and geometry',
  },
  {
    id: 'av-clearance', section: 'AV', title: 'Measured or assumed clearance',
    terms: ['clearance', 'ceiling', 'height', 'measured', 'assumed', 'evidence', 'survey'],
    body: 'Every input is measured, assumed or missing. A value is measured only when you record a survey, drawing or manufacturer reference for it; a number typed in or taken from a generated object is assumed. A result is measured only when all its inputs are measured.',
    advanced: '“Ceiling above lens” and “Ceiling above screen top” subtract heights; a negative value means the object is above the ceiling. They are not rigging or structural approval.',
  },
  {
    id: 'av-missing-lens', section: 'AV', title: 'Missing lens data',
    terms: ['missing', 'lens missing', 'blocked', 'unavailable', 'no ratio', 'datasheet'],
    body: '“Blocked: missing Lens throw ratio” means no ratio is recorded for the chosen lens object. Results that need it stay blocked rather than guessing.',
    steps: ['In the AV inspector, choose a Projector lens object first; the ratio fields stay unavailable until a lens is chosen.', 'Find the throw-ratio range on the projector lens datasheet.', 'Enter it in “Lens minimum ratio” and “Lens maximum ratio”, set the reference to the datasheet, and choose “Save AV setup”.'],
    viewOnly: 'An editor needs to enter the lens throw ratio.',
  },
  {
    id: 'av-estimate', section: 'AV', title: 'Why an estimate cannot confirm fit',
    terms: ['fit', 'confirm', 'approve', 'certify', 'does it fit', 'estimate', 'guarantee'],
    body: 'The inspector computes ideal flat geometry from the inputs you give. It cannot see brackets, lens offsets, brightness, obstructions or the real room, so even a fully measured result is a check to discuss with the AV provider, not a confirmation that equipment fits.',
  },
  {
    id: 'av-handoff', section: 'AV', title: 'Before handing off AV',
    terms: ['handoff', 'hand off', 'unresolved', 'questions', 'export', 'provider', 'send'],
    body: 'The list under the results, “Unresolved AV questions”, names every missing input and every stale zone or route reference. Resolve or acknowledge each one before sending the setup on.',
    control: 'AV inspector · evidence and geometry',
  },
];

const normal = (text: string) => text.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Rank topics by title, then term, then body match. Empty query keeps order. */
export function searchExperienceHelp(query: string, topics: HelpTopic[] = HELP_TOPICS): HelpTopic[] {
  const q = normal(query);
  if (!q) return topics;
  const score = (t: HelpTopic) => {
    const title = normal(t.title), terms = t.terms.map(normal);
    if (title === q || terms.includes(q)) return 4;
    if (title.includes(q)) return 3;
    if (terms.some(term => term.includes(q) || (q.includes(term) && term.length > 3))) return 2;
    return normal(`${t.body} ${t.steps?.join(' ') ?? ''} ${t.advanced ?? ''}`).includes(q) ? 1 : 0;
  };
  return topics.map((t, i) => ({ t, i, s: score(t) })).filter(r => r.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).map(r => r.t);
}

export interface HelpContext {
  plan: Pick<SavedExperiencePlan, 'zones' | 'routes'> | null;
  zoneId?: string | null;
  stopId?: string | null;
  avSaved?: boolean;
}

/** The one next step that matches the plan as it stands. */
export function nextExperienceStep(context: HelpContext): HelpTopicId {
  const { plan } = context;
  if (!plan || !plan.zones.length) return 'first-zone';
  if (!plan.routes.some(r => r.stopIds.length)) return 'add-stop';
  if (context.zoneId && !context.stopId) return 'zone-without-stop';
  return 'journey';
}

export const helpTopic = (id: HelpTopicId) => HELP_TOPICS.find(t => t.id === id)!;
