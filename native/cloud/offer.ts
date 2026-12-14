/**
 * One rented-GPU offer, the owner approvals #415 requires before spending,
 * and an unapplied, credential-free provisioning plan.
 *
 * Every price, quota, region and cold-start figure is operator-supplied with a
 * dated source. A missing value stays null and makes the plan unresolved; it
 * is never filled with a default.
 */
import { digestOf } from './canonical';

/** Money is an integer number of micro-units (1e-6) of one ISO-4217 currency: exact, no floats. */
export interface Money { currency: string; micros: number }

export interface Offer {
  /** Operator label for this offer; not a provider account or project identifier. */
  label: string;
  provider: string;
  machine: string;
  gpu: { model: string; count: number; memoryBytes: number | null };
  vcpus: number | null;
  memoryBytes: number | null;
  /** Region the operator selected; null until chosen. */
  region: string | null;
  /** GPU quota the operator checked in the isolated account, with the date checked. */
  quota: { gpus: number | null; checkedAt: string | null };
  disk: { bootGb: number; scratchGb: number; scratchKind: 'boot-volume' | 'separate-volume' | 'local-ephemeral' };
  billing: { granularitySeconds: number | null; minimumSeconds: number | null };
  tariff: {
    currency: string;
    computeMicrosPerHour: number | null;
    /** Disk is billed per GB per month; the month length the provider uses must be stated. */
    diskMicrosPerGbMonth: number | null;
    diskMonthSeconds: number | null;
    egressMicrosPerGb: number | null;
    ingressMicrosPerGb: number | null;
    /** Bytes in the provider's billing "GB" (1e9 or 2^30). */
    transferGbBytes: number | null;
    /** Where every figure above came from, and when it was read. Null: unresolved. */
    source: { url: string; retrievedAt: string } | null;
  };
  /** An estimate until a real boot is observed. */
  coldStart: { seconds: number | null; basis: 'estimate' | 'observed' | 'unknown' };
}

export const OWNER_GATES = ['account', 'region', 'offer', 'gpuDriver', 'inputs', 'maxTotal', 'shutdownAt'] as const;
export type OwnerGate = (typeof OWNER_GATES)[number];

/** #415: before spending, the owner approves each of these. Values are references, never secrets. */
export interface Approvals {
  account: { state: 'pending' } | { state: 'approved'; reference: string; approvedAt: string };
  region: { state: 'pending' } | { state: 'approved'; region: string; approvedAt: string };
  offer: { state: 'pending' } | { state: 'approved'; offerDigest: string; datedSource: string; approvedAt: string };
  gpuDriver: { state: 'pending' } | { state: 'approved'; gpu: string; driver: string; approvedAt: string };
  inputs: { state: 'pending' } | { state: 'approved'; digests: string[]; approvedAt: string };
  maxTotal: { state: 'pending' } | { state: 'approved'; cap: Money; approvedAt: string };
  shutdownAt: { state: 'pending' } | { state: 'approved'; at: string; approvedAt: string };
}

export const pendingApprovals = (): Approvals => ({
  account: { state: 'pending' }, region: { state: 'pending' }, offer: { state: 'pending' }, gpuDriver: { state: 'pending' },
  inputs: { state: 'pending' }, maxTotal: { state: 'pending' }, shutdownAt: { state: 'pending' },
});

export const offerDigest = (offer: Offer) => digestOf(offer);

/** Fields that keep an offer unresolved. */
export function unresolvedOffer(offer: Offer): string[] {
  const missing: string[] = [];
  if (offer.region === null) missing.push('region');
  if (offer.quota.gpus === null || offer.quota.checkedAt === null) missing.push('quota');
  if (offer.quota.gpus !== null && offer.quota.gpus < offer.gpu.count) missing.push(`quota: ${offer.quota.gpus} GPUs < ${offer.gpu.count} required`);
  if (offer.billing.granularitySeconds === null) missing.push('billing.granularitySeconds');
  if (offer.billing.minimumSeconds === null) missing.push('billing.minimumSeconds');
  const t = offer.tariff;
  for (const key of ['computeMicrosPerHour', 'diskMicrosPerGbMonth', 'diskMonthSeconds', 'egressMicrosPerGb', 'ingressMicrosPerGb', 'transferGbBytes'] as const)
    if (t[key] === null) missing.push(`tariff.${key}`);
  if (t.source === null) missing.push('tariff.source (dated official page)');
  if (offer.gpu.memoryBytes === null) missing.push('gpu.memoryBytes');
  return missing;
}

/** #415 task 30: the smallest record that lets the owner decide on one offer. */
export function decisionRecord(offer: Offer, approvals: Approvals) {
  return {
    offer: { label: offer.label, provider: offer.provider, machine: offer.machine, gpu: offer.gpu, region: offer.region, digest: offerDigest(offer) },
    tariffSource: offer.tariff.source,
    billing: offer.billing,
    coldStart: offer.coldStart,
    unresolved: unresolvedOffer(offer),
    gates: Object.fromEntries(OWNER_GATES.map(g => [g, approvals[g].state])) as Record<OwnerGate, 'pending' | 'approved'>,
    decision: OWNER_GATES.every(g => approvals[g].state === 'approved') && !unresolvedOffer(offer).length ? 'ready for owner sign-off' as const : 'blocked' as const,
  };
}

export interface PlanInput {
  offer: Offer;
  approvals: Approvals;
  /** Origins the node may reach. Everything else, and all inbound traffic, is denied. */
  egress: { controlPlane: string; artifactStorage: string };
  image: { revision: string; manifestDigest: string };
  /** Role accountable for teardown (#415: one operator). A role, not a person's account. */
  teardownOwner: string;
  /** When the plan itself stops being valid if not applied. */
  planExpiresAt: string;
}

/**
 * The dry-run provisioning plan. It is never applied here: `applied` is the
 * literal false, and it names the credentials an operator would need without
 * holding any of them.
 */
export function provisioningPlan(input: PlanInput) {
  const { offer, approvals } = input;
  const blockers = [
    ...OWNER_GATES.filter(g => approvals[g].state !== 'approved').map(g => `owner approval pending: ${g}`),
    ...unresolvedOffer(offer).map(f => `unresolved: ${f}`),
  ];
  const origins = [input.egress.controlPlane, input.egress.artifactStorage].map(o => new URL(o));
  for (const o of origins) if (o.protocol !== 'https:' || o.pathname !== '/' || o.username || o.password) blockers.push(`egress ${o.href} must be a bare https origin`);
  const shutdownAt = approvals.shutdownAt.state === 'approved' ? approvals.shutdownAt.at : null;
  if (shutdownAt === null) blockers.push('no shutdown time: the plan has no expiry');
  const plan = {
    schema: 'scenographist.cloud-plan/1' as const,
    applied: false as const,
    status: blockers.length ? 'blocked' as const : 'ready-for-operator' as const,
    blockers,
    planExpiresAt: input.planExpiresAt,
    offer: { label: offer.label, digest: offerDigest(offer), region: offer.region },
    image: input.image,
    node: {
      count: 1,
      shutdownAt,
      /** Scheduled provider-side at creation, so expiry does not depend on the controller staying up. */
      providerSideStop: shutdownAt ? { at: shutdownAt, action: 'terminate-and-delete-disks' as const } : null,
      disks: [
        { role: 'boot', gb: offer.disk.bootGb, deleteOnTerminate: true },
        ...(offer.disk.scratchKind === 'separate-volume' ? [{ role: 'scratch', gb: offer.disk.scratchGb, deleteOnTerminate: true }] : []),
      ],
      network: { ingress: [] as string[], publicAddress: 'provider-default-for-egress-only', egressOrigins: origins.map(o => o.origin) },
      agentConfig: { mode: 'dedicated' as const, host: { class: 'cloud-ephemeral' as const, region: offer.region, expiresAt: shutdownAt, image: input.image } },
    },
    /** Named, never included. Provisioning credentials stay on the operator's side, never on the node. */
    credentialsNeededBy: {
      operatorWorkstation: ['provider provisioning credential scoped to the isolated account'],
      node: ['single-use enrollment code (environment + pool scoped, expiring)'],
      jobProcess: [] as string[],
    },
    teardown: { owner: input.teardownOwner, teardownId: '', steps: ['revoke node identity', 'terminate instance', 'delete disks', 'release addresses', 'list leftover billable resources', 'reconcile dated bill'] },
  };
  plan.teardown.teardownId = `td-${digestOf({ offer: plan.offer, image: plan.image, shutdownAt }).slice(7, 23)}`;
  return plan;
}
export type ProvisioningPlan = ReturnType<typeof provisioningPlan>;
