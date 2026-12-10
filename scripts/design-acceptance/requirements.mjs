// Public acceptance IDs only. Private artboard links and source exports stay local.
export const viewportSets = {
  platform: { D: [1440, 900], P: [390, 844] },
  field: { P320: [320, 568], P390: [390, 844], T768: [768, 1024], T834: [834, 1112], L844: [844, 390] },
};

export const checks = {
  shell: 'Reuse the approved shell, typography and tokens; preserve older artboards.',
  synthetic: 'Use synthetic content and distinguish simulation from application/provider evidence.',
  units: 'Keep canonical metres; display preferences do not rescale geometry.',
  provenance: 'Keep exact geometry, visual proxies and measured/assumed/missing inputs distinct.',
  keyboard: 'Label controls, provide keyboard completion and restore focus predictably.',
  recovery: 'Reopening restores every saved field and committed upload (both First project references); an interruption never discards a successful receipt.',
  optional: 'An all-empty optional brief preserves the existing prose-only workflow.',
  retry: 'Retry the missing reference/action without duplicating or discarding saved work.',
  acknowledgement: 'Saved follows acknowledgement; interrupted/uncertain outcomes remain explicit.',
  journey: 'Keep zone/stop identity and ordered route references through takes and undo.',
  venue: 'Identify the route segment leaving the venue; geometry is not safety certification.',
  av: 'A missing lens/input blocks dependent results; missing is not zero or measured.',
  selection: 'Show selected identity without relying on colour and offer a dragging alternative.',
  revision: 'A comment at stop two retains its source take and links to the next revision/handoff.',
  handoff: 'Show units, frozen revision, source, assumptions, exact/proxy counts and destination.',
  access: 'Expired, revoked or denied access reveals no private scene or account content.',
  download: 'A failed download retains the selected package and offers an explicit retry.',
  readOnly: 'The operations overview and incident detail do not execute remediation.',
  freshness: 'Expose as-of/freshness and unavailable telemetry; missing values never become zero.',
  privileged: 'Privileged-action design requires actor, reason, confirmation and a separate capability gate.',
  scope: 'Show connector direction, supported data, selected project, last exchange and revoke.',
  conflict: 'Conflicting revisions preserve the local draft and require an explicit reconciliation choice.',
  permissions: 'Denied capture has a library/file or typed alternative and preserves other work.',
  reach: 'Primary controls fit the content width; check effective centre and edge hit areas.',
  canvas: 'Use a canvas-sized surface, buffer mapping, pointer capture/cancel and rotation-safe history.',
  tasks: 'New Task/search fit with either sidebar state; creation and reopening remain reachable.',
  filters: 'Expose the selected filter on load and keyboard/screen-reader access to every option.',
  continuity: 'Carry the same project, photograph, markup, task and saved-take identity through the flow.',
  device: 'Mark OS permission UI, software keyboard, one-hand reach, insets, pen and spoken AT as requiring physical-device evidence.',
};

const base = ['shell', 'synthetic', 'units', 'provenance', 'keyboard'];
export const flows = [
  { issue: 149, id: 'FP', title: 'First project', viewports: 'platform', issues: [134, 6], states: {
    empty: ['optional', 'reach'], partial: ['recovery', 'acknowledgement'],
    saved: ['recovery', 'acknowledgement'], interrupted: ['recovery', 'retry', 'acknowledgement'],
  } },
  { issue: 149, id: 'ES', title: 'Experience Studio', viewports: 'platform', issues: [133, 135, 136], states: {
    empty: ['journey'], plan: ['journey', 'selection'], saving: ['journey', 'acknowledgement'],
    'outside-venue': ['journey', 'venue'], 'missing-lens': ['av'], 'keyboard-selection': ['selection', 'journey'],
  } },
  { issue: 149, id: 'RI', title: 'Review and installation', viewports: 'platform', issues: [138, 140, 161], states: {
    empty: ['revision'], walkthrough: ['revision', 'journey'], 'comment-saving': ['revision', 'acknowledgement'],
    'revised-stop': ['revision', 'handoff'], 'installer-sheet': ['handoff', 'av'],
    'expired-link': ['access'], 'failed-download': ['download', 'handoff'],
  } },
  { issue: 149, id: 'SA', title: 'Super Admin', viewports: 'platform', issues: [126, 128, 129, 130], states: {
    empty: ['readOnly', 'freshness'], overview: ['readOnly', 'freshness'], loading: ['readOnly', 'freshness'],
    incident: ['readOnly', 'freshness'], 'access-denied': ['access'],
    'partially-unavailable': ['readOnly', 'freshness'], recovered: ['readOnly', 'freshness'],
    'stale-telemetry': ['readOnly', 'freshness'], 'filtered-audit': ['readOnly', 'freshness'],
    'privileged-confirmation': ['privileged', 'readOnly'],
  } },
  { issue: 149, id: 'CO', title: 'Connect', viewports: 'platform', issues: [141, 142, 143, 144, 145, 146], states: {
    empty: ['scope'], directory: ['scope'], connecting: ['scope', 'acknowledgement'],
    'read-only': ['scope', 'readOnly'], 'revision-conflict': ['scope', 'conflict'],
    'expired-token': ['scope', 'access'], 'unsupported-receiver': ['scope'], revoked: ['scope', 'access'],
  } },
  { issue: 158, id: 'SV', title: 'Continuous site visit', viewports: 'field', issues: [151, 152, 153, 154, 155, 156, 157], states: {
    'project-empty-assets': ['continuity', 'filters', 'reach'],
    'photo-permission-denied': ['continuity', 'permissions', 'reach'],
    'photo-saving': ['continuity', 'acknowledgement'], 'photo-offline': ['continuity', 'acknowledgement', 'recovery'],
    'photo-retry': ['continuity', 'retry', 'recovery'], markup: ['continuity', 'canvas', 'selection'],
    'revision-conflict': ['continuity', 'conflict'], task: ['continuity', 'tasks'],
    'saved-take-review': ['continuity', 'revision', 'journey'],
  } },
];

export function requirements() {
  return flows.flatMap(flow => Object.entries(viewportSets[flow.viewports]).flatMap(([viewport, [width, height]]) =>
    Object.entries(flow.states).map(([state, specific]) => ({
      key: [flow.issue, flow.id, viewport, state].join('.'), issue: flow.issue, flow: flow.title, state,
      viewport, width, height, issues: flow.issues,
      checks: [...new Set([...base, ...specific, ...(viewport === 'D' ? [] : ['device'])])],
    }))));
}
