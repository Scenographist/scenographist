import { describe, expect, it } from 'vitest';
import { exhibitionPlan, stopIds } from '../../tests/fixtures/experience/second-revision';
import { assessVisitorAccess, compareFinding, hashRecord, previewVenue, reviewForVenue, syncFinding } from '../../shared/venue/operations';
import { distributionHolds, reconcileCustody, restoreTour } from '../../shared/venue/custody';
import { sha256Hex } from '../../shared/export/take-publication';

const key = (digit: string) => digit.repeat(64);
const a = { takeId: 'a', projectId: 'project-1', revision: 1, sha256: key('a') };
const b = { ...a, takeId: 'b', revision: 2, sha256: key('b') };
const time = new Date('2026-12-22T10:00:00Z');
const encode = (value: string) => new TextEncoder().encode(value);
const context = { luminaire: key('1'), duration: key('2'), audience: key('3'), room: key('4'), brief: key('5') };
const freeze = <T>(value: T): T => Object.freeze(value);

describe('venue variants and findings', () => {
  it('compares a smaller venue and missing projector without changing the first digest or the repeated visits', async () => {
    const plan = exhibitionPlan();
    const master = freeze({ version: 1, take: a, envelope: plan.venue, equipment: { projector: 'device-1' }, language: 'en-CA', deliveryDate: '2027-01-03' });
    const baseDigest = await hashRecord(master);
    const first = { version: 1, id: 'venue-first', baseDigest, overrides: {} };
    const firstResult = await previewVenue(master, first, plan);
    expect(firstResult).toMatchObject({ status: 'ready', routeViolations: [], recheck: [] });
    const second = await previewVenue(master, { ...first, id: 'venue-second', overrides: {
      equipment: { projector: null }, envelope: [{ x: -8, z: -5 }, { x: 8, z: -5 }, { x: 8, z: 5 }, { x: -8, z: 5 }],
    } }, plan);
    expect(second).toMatchObject({ changed: ['envelope', 'equipment'], recheck: ['av', 'conservation', 'route', 'sightline'],
      routeViolations: [{ segmentId: 'segment-0' }, { segmentId: 'segment-2' }],
      missingEquipment: ['projector'], orderedVisits: [{ stopIds, zoneIds: ['zone-0', 'zone-1', 'zone-2', 'zone-1'] }] });
    expect(await previewVenue(master, first, plan)).toEqual(firstResult);
    expect(await previewVenue({ ...master, take: b }, first, plan)).toMatchObject({ status: 'review_master' });
  });

  it('scopes a finding to A, checks access at both writes and rejects a forged acknowledgement', async () => {
    const bytes = encode('fixture PNG bytes');
    const finding = { version: 1 as const, id: 'finding', venueId: 'venue', source: a, subject: 'opening',
      measured: { value: 2000, unit: 'mm' as const }, observation: 'Apply only after reviewing B', assignee: 'technician',
      due: '2027-01-03', photo: { sha256: await sha256Hex(bytes), size: bytes.length, type: 'image/png' as const } };
    expect(compareFinding(finding, b)).toMatchObject({ finding: { source: a }, needsReview: true });
    expect(() => compareFinding(finding, { ...b, projectId: 'another' })).toThrow('another project');
    const calls: string[] = [];
    const port = { canWrite: async () => { calls.push('access'); return calls.length === 1; },
      uploadPhoto: async () => { calls.push('photo'); },
      submit: async () => ({ id: 'unexpected', payloadSha256: key('f') }) };
    expect(await syncFinding({ finding, bytes }, port)).toEqual({ status: 'denied' });
    expect(calls).toEqual(['access', 'photo', 'access']);
    await expect(syncFinding({ finding, bytes }, { ...port, canWrite: async () => true })).rejects.toThrow('acknowledgement');
    await expect(syncFinding({ finding, bytes: encode('bad') }, port)).rejects.toThrow('photo');
  });
});

describe('venue review and custody', () => {
  it('preserves review rationale at A and marks only changed evidence stale', () => {
    const review = { version: 1, id: 'review', kind: 'illumination', venueId: 'here', source: a, context, conditions: 'Loan terms',
      observations: 'Synthetic witness log', reviewer: { ref: 'reviewer', authority: 'Collection registrar', qualificationEvidence: key('6') },
      method: 'witnessed', disposition: 'accepted', expiresAt: '2026-12-24T10:00:00Z',
      rationale: 'Bound to authored fixture', evidence: key('7'), criterion: { threshold: 50, observed: 50, unit: 'lx', comparison: 'at-most' } };
    const scope = { id: 'here', source: a, context };
    expect(reviewForVenue(review, scope, time)).toMatchObject({ status: 'observed', withinLimit: true });
    for (const override of [{ criterion: null }, { reviewer: null }, { method: 'predicted' }])
      expect(reviewForVenue({ ...review, ...override }, scope, time).status).toBe('pending');
    const changed = { ...scope, source: b, context: { ...context, duration: key('9') } };
    expect(reviewForVenue(review, changed, time).status).toBe('observed');
    expect(reviewForVenue({ ...review, kind: 'exposure', criterion: { ...review.criterion, unit: 'lx-h' } }, changed, time)).toMatchObject({ status: 'stale', changed: ['duration'], source: a });
    expect(reviewForVenue(review, { ...scope, id: 'elsewhere' }, time).status).toBe('stale');
    expect(reviewForVenue(review, scope, new Date('2026-12-24T10:00:00Z')).status).toBe('stale');
  });

  it('keeps access alternatives distinct and refuses observations without consent', () => {
    const access = { version: 1, silentEquivalent: 'Captions', seatedAlternative: 'Seat near entry', quietRouteId: 'quiet', assistedAlternative: 'Host accompaniment',
      session: { queueSeconds: 120, engagementSeconds: 30, consented: true, observations: { missedCues: 1, optOuts: 1, fatigueReports: 0 } } };
    expect(assessVisitorAccess(access, ['quiet'])).toMatchObject({ missing: [], plan: { session: { queueSeconds: 120, engagementSeconds: 30 } } });
    expect(assessVisitorAccess(access, ['elsewhere']).missing).toEqual(['quiet route']);
    expect(() => assessVisitorAccess({ ...access, session: { ...access.session, consented: false } }, ['quiet'])).toThrow();
  });

  it('verifies local files, holds dependent installation and applies current distribution rights separately', async () => {
    const bytes = encode('parts');
    const init = { bytes: bytes.length, sha256: await sha256Hex(bytes), installNotes: 'Synthetic part' };
    const inventory = { version: 1, source: a, migration: { from: 1, instructions: 'Restore unchanged' }, items: [
      { ...init, id: 'projector', path: 'av/projector.txt', dependencies: [], installationChecks: ['throw'] },
      { ...init, id: 'screen', path: 'av/screen.txt', dependencies: ['projector'], installationChecks: ['frame'] },
    ] };
    const manifestSha256 = await hashRecord(inventory);
    const files = new Map(inventory.items.map(({ path }) => [path, bytes]));
    expect(await restoreTour(inventory, manifestSha256, files)).toMatchObject({ ready: true, rows: [{ status: 'verified' }, { status: 'verified' }] });
    expect(await restoreTour(inventory, manifestSha256, files, new Map([['projector', 'second-device']]))).toMatchObject({
      ready: false, rows: [{ status: 'substitution', recheck: ['throw'] }, { status: 'hold', recheck: ['frame', 'throw'] }],
    });
    const partial = new Map(files);
    partial.set('av/screen.txt', encode('other'));
    expect(await restoreTour(inventory, manifestSha256, partial)).toMatchObject({ rows: [{ status: 'verified' }, { status: 'hold', reasons: ['file fixity differs'] }] });
    await expect(restoreTour(inventory, key('f'), files)).rejects.toThrow('frozen digest');
    const scope = { projectId: a.projectId, manifestSha256, componentIds: ['projector', 'screen'], minimumGeneration: 2 };
    const policy = { version: 1, projectId: a.projectId, manifestSha256, generation: 2, expiresAt: '2026-12-24T10:00:00Z',
      items: { projector: { status: 'embargoed', evidence: key('a'), notification: 'unresolved' },
        screen: { status: 'approved', evidence: key('b'), notification: 'not_distributed' } } };
    expect(distributionHolds(policy, scope, time)).toEqual([{ id: 'projector', reason: 'embargoed', notification: 'unresolved' }]);
    expect(distributionHolds({ ...policy, generation: 1 }, scope, time)).toHaveLength(2);
  });

  it('reconciles latest receipts per stable component without counting a planned reuse', () => {
    const receipt = { componentId: 'one', venueId: 'first', state: 'returned', destination: 'store', evidence: key('a'), measuredQuantity: 1 };
    const rows = [{ ...receipt, id: 'r1', at: '2026-12-20T10:00:00Z' },
      { ...receipt, id: 'r2', at: '2026-12-21T10:00:00Z', state: 'reused', venueId: 'next', destination: 'next' },
      { ...receipt, id: 'r3', componentId: 'two', at: '2026-12-21T10:00:00Z', state: 'planned_reuse', measuredQuantity: null }];
    expect(reconcileCustody(rows, ['one', 'two', 'three'])).toMatchObject({ measured: 1, unknownQuantity: ['two', 'three'],
      latest: [{ receipt: { id: 'r2' } }, { receipt: { state: 'planned_reuse' } }, { receipt: null }] });
    expect(() => reconcileCustody([{ ...rows[0], evidence: null }], ['one'])).toThrow();
    expect(() => reconcileCustody([...rows, { ...rows[1], id: 'r4' }], ['one', 'two'])).toThrow('Ambiguous');
  });
});
