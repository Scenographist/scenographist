/**
 * The only way to reach AWS from the farm (#1442). Plain HTTPS, signed here
 * (Signature Version 4), without a vendor SDK. Calls are listed by name, because
 * every EC2 call has the same method and path. Which are allowed is the owner's
 * decision (D28), so the caller passes the list and there is no default.
 */
import { EgressRefused } from './egress';

export const AWS_CALLS = [
  'ec2:RunInstances', 'ec2:TerminateInstances', 'ec2:DeleteVolume',
  'ec2:DescribeInstances', 'ec2:DescribeVolumes', 'ec2:DescribeAddresses', 'ec2:DescribeSnapshots',
  'scheduler:CreateSchedule', 'scheduler:GetSchedule', 'scheduler:DeleteSchedule',
] as const;
export type AwsCall = (typeof AWS_CALLS)[number];
export interface AwsKeys { accessKeyId: string; secretAccessKey: string; sessionToken?: string }
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const text = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async (s: string) => hex(await crypto.subtle.digest('SHA-256', text.encode(s)));
async function hmac(key: Uint8Array | ArrayBuffer, message: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', new Uint8Array(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, text.encode(message));
}
/** RFC 3986: also what encodeURIComponent leaves alone. */
export const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export async function signAws(o: { method: string; url: string; body: string; contentType?: string; service: string; region: string; keys: AwsKeys; nowMs: number }): Promise<Record<string, string>> {
  const { host, pathname, searchParams } = new URL(o.url);
  const at = new Date(o.nowMs).toISOString().replace(/[-:]|\.\d{3}/g, ''), day = at.slice(0, 8);
  const signed: Record<string, string> = {
    ...(o.contentType ? { 'content-type': o.contentType } : {}), host, 'x-amz-date': at,
    ...(o.keys.sessionToken ? { 'x-amz-security-token': o.keys.sessionToken } : {}),
  };
  const names = Object.keys(signed).sort();
  const query = [...searchParams].map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join('&');
  const request = [o.method, pathname, query, ...names.map(n => `${n}:${signed[n]}`), '', names.join(';'), await sha(o.body)].join('\n');
  const scope = `${day}/${o.region}/${o.service}/aws4_request`;
  let key: Uint8Array | ArrayBuffer = text.encode(`AWS4${o.keys.secretAccessKey}`);
  for (const part of [day, o.region, o.service, 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, `AWS4-HMAC-SHA256\n${at}\n${scope}\n${await sha(request)}`));
  const { host: _, ...headers } = signed;
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${o.keys.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

/** An element: its text, or its children by name. */
export interface Xml { text: string; children: { name: string; node: Xml }[] }
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** The plain XML that EC2 answers with. Anything else (a document type, a comment, a wrong end tag) is refused. */
export function parseXml(source: string): Xml {
  const root: Xml = { text: '', children: [] }, open: { name: string; node: Xml }[] = [{ name: '', node: root }];
  const plain = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    if (!(e in ENTITIES)) throw new Error('Unreadable provider answer');
    return ENTITIES[e];
  });
  const body = source.replace(/^\uFEFF?\s*<\?xml[^>]*\?>/, '');
  let end = 0;
  for (const m of body.matchAll(/<(\/?)([A-Za-z][\w.:-]*)((?:\s[^<>]*?)?)(\/?)>/g)) {
    const here = open[open.length - 1], between = body.slice(end, m.index);
    if (between.includes('<')) throw new Error('Unreadable provider answer');
    here.node.text += plain(between);
    end = m.index + m[0].length;
    if (m[1]) { if (open.length < 2 || here.name !== m[2]) throw new Error('Unreadable provider answer'); open.pop(); continue; }
    const node: Xml = { text: '', children: [] };
    here.node.children.push({ name: m[2], node });
    if (!m[4]) open.push({ name: m[2], node });
    if (open.length > 40) throw new Error('Unreadable provider answer');
  }
  if (open.length !== 1 || root.children.length !== 1 || body.slice(end).trim()) throw new Error('Unreadable provider answer');
  return root.children[0].node;
}
export const child = (node: Xml | undefined, ...path: string[]): Xml | undefined =>
  path.reduce<Xml | undefined>((at, name) => at?.children.find(c => c.name === name)?.node, node);
export const value = (node: Xml | undefined, ...path: string[]) => child(node, ...path)?.text.trim() ?? '';
export const items = (node: Xml | undefined, set: string): Xml[] => (child(node, set)?.children ?? []).filter(c => c.name === 'item').map(c => c.node);

/** AWS said no. Its code is a fixed word; its message can name accounts and roles, so it is not kept. */
export class AwsError extends Error {
  constructor(readonly call: AwsCall, readonly status: number, readonly code: string) { super(`${call} answered ${status} ${code}`); }
}
const code = (s: string | undefined) => (s && /^[A-Za-z][A-Za-z0-9.]{0,80}$/.test(s) ? s : 'unknown');

export function awsApi(o: { region: string; allowed: readonly AwsCall[]; keys: AwsKeys; now(): number; fetch: Fetch }) {
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(o.region)) throw new EgressRefused('Not an AWS region');
  const send = async (call: AwsCall, method: string, path: string, body: string, contentType?: string) => {
    if (!o.allowed.includes(call)) throw new EgressRefused(`${call} is not allowed`);
    const service = call.split(':')[0], url = `https://${service}.${o.region}.amazonaws.com${path}`;
    const headers = await signAws({ method, url, body, contentType, service, region: o.region, keys: o.keys, nowMs: o.now() });
    const response = await o.fetch(url, { method, redirect: 'manual', headers, ...(body ? { body } : {}) });
    if (response.status >= 300 && response.status < 400) throw new EgressRefused('The provider answered with a redirect');
    return response;
  };
  return {
    async ec2(action: 'RunInstances' | 'TerminateInstances' | 'DeleteVolume' | 'DescribeInstances' | 'DescribeVolumes' | 'DescribeAddresses' | 'DescribeSnapshots', params: Record<string, string>): Promise<Xml> {
      const call = `ec2:${action}` as const;
      const body = Object.entries({ Action: action, Version: '2016-11-15', ...params }).map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&');
      const response = await send(call, 'POST', '/', body, 'application/x-www-form-urlencoded; charset=utf-8');
      const answer = await response.text();
      if (!response.ok) {
        let said: string | undefined;
        try { said = value(items0(parseXml(answer)), 'Code'); } catch { /* the status is enough */ }
        throw new AwsError(call, response.status, code(said));
      }
      return parseXml(answer);
    },
    async schedule(action: 'CreateSchedule' | 'GetSchedule' | 'DeleteSchedule', group: string, name: string, input?: object): Promise<Record<string, unknown>> {
      const call = `scheduler:${action}` as const;
      if (![group, name].every(s => /^[0-9a-zA-Z_-]{1,64}$/.test(s))) throw new EgressRefused('Not a schedule name');
      const method = action === 'CreateSchedule' ? 'POST' : action === 'GetSchedule' ? 'GET' : 'DELETE';
      const response = await send(call, method, `/schedules/${name}${input ? '' : `?groupName=${group}`}`, input ? JSON.stringify({ ...input, GroupName: group }) : '', input && 'application/json');
      if (!response.ok) throw new AwsError(call, response.status, code(response.headers.get('x-amzn-errortype')?.split(':')[0]));
      return JSON.parse((await response.text()) || '{}') as Record<string, unknown>;
    },
  };
}
export type AwsApi = ReturnType<typeof awsApi>;
/** EC2 errors: Response > Errors > Error. */
const items0 = (answer: Xml) => child(answer, 'Errors', 'Error');
