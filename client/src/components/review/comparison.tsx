import { useEffect, useRef, useState } from 'react';
import type { Scene } from '@shared/scene';
import type { CameraPose } from '@/components/studio/viewport';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useShortcut } from '@/lib/shortcuts';
import { reviewTokenFromUrl } from './journey';

export interface ReviewData {
  link: {access: 'view' | 'comment'; takeId?: string; takeName: string; takeDate: string; sceneName: string; expiresAt?: string | null};
  scene: Scene;
  viewpoints: (CameraPose & {id: string; name: string; camera?: boolean})[];
  ar?: Record<string, string>;
}
type Comparison = {token: string; grant: string; data: ReviewData};

/** Each frozen take needs its own owner-issued capability and existing lease.
 * An old pinned link never authorizes arbitrary future take snapshots. */
export function useReviewComparison(source: ReviewData, sourceToken: string) {
  const [value, setValue] = useState<Comparison | null>(null);
  const [working, setWorking] = useState(false), [error, setError] = useState(''), [needsPassword, setNeedsPassword] = useState(false);
  const request = useRef(0), controller = useRef<AbortController>();
  const clear = () => { request.current++; controller.current?.abort(); setValue(null); setWorking(false); setError(''); setNeedsPassword(false); };
  useEffect(() => () => {request.current++;controller.current?.abort();}, []);
  async function load(url: string, password: string) {
    const generation = ++request.current;
    controller.current?.abort();const abort = controller.current = new AbortController();
    setWorking(true);setError('');setValue(null);
    try {
      const token = reviewTokenFromUrl(url, location.origin);
      if (token === sourceToken) throw new Error('Use a review link for a different saved take.');
      let grant = sessionStorage.getItem(`review-grant:${token}`) ?? '';
      const call = async (path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers);if (grant) headers.set('X-Review-Grant', grant);
        const response = await fetch(`/api/review/${encodeURIComponent(token)}${path}`, {...init, headers, signal: abort.signal, credentials: 'omit'});
        return {response, body: await response.json().catch(() => ({}))};
      };
      let result = await call('');
      if (result.response.status === 401 && result.body.details?.passwordRequired) {
        if (generation === request.current) setNeedsPassword(true);
        if (!password) throw new Error('The revised review link needs its password.');
        const unlocked = await call('/unlock', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({password})});
        if (!unlocked.response.ok) throw new Error(unlocked.body.error ?? 'Could not unlock the revised review.');
        grant = unlocked.body.grant;result = await call('');
      }
      if (!result.response.ok) throw new Error(result.body.error ?? 'Could not open the revised review. Retry with the owner’s link.');
      const data = result.body as ReviewData;
      if (data.scene.id !== source.scene.id) throw new Error('Choose a revised take of the same scene.');
      if (!data.link.takeId || !source.link.takeId || data.link.takeId === source.link.takeId) throw new Error('This link shows the same take. Choose a revised saved take.');
      if (generation !== request.current) return;
      if (grant) sessionStorage.setItem(`review-grant:${token}`, grant);
      setValue({token, grant, data});setNeedsPassword(false);
    } catch (e) {
      if (generation === request.current && !abort.signal.aborted) setError(e instanceof Error ? e.message : 'Could not compare this review.');
    } finally {if (generation === request.current) setWorking(false);}
  }
  useEffect(() => {
    if (!value) return;
    let closed = false, socket: WebSocket, timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      const params = new URLSearchParams();if (value.grant) params.set('grant', value.grant);
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/review/${encodeURIComponent(value.token)}/live?${params}`);
      socket.onclose = event => {
        if (closed) return;
        if (event.code === 4403) {
          request.current++;controller.current?.abort();setValue(null);setWorking(false);
          sessionStorage.removeItem(`review-grant:${value.token}`);
          setError(event.reason || 'The revised review is no longer available. Returned to the source take.');
        } else timer = setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {closed = true;clearTimeout(timer);socket?.close();};
  }, [value]);
  return {value, working, error, needsPassword, load, clear};
}

export function ComparisonControls({state}: {state: ReturnType<typeof useReviewComparison>}) {
  const [url, setUrl] = useState(''), [password, setPassword] = useState('');
  const disclosure = useRef<HTMLDetailsElement>(null), input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!state.value || !disclosure.current) return;
    const focusViewport = disclosure.current.contains(document.activeElement);
    disclosure.current.open = false;
    if (focusViewport) document.querySelector<HTMLElement>('[aria-label="Scene viewport"]')?.focus();
  }, [state.value]);
  useShortcut({id: 'review-comparison-open', label: 'Review: compare a revised take', key: '', run: () => {if (disclosure.current) disclosure.current.open = true;input.current?.focus();}});
  useShortcut({id: 'review-comparison-source', label: 'Review: return to source take', key: '', enabled: () => !!state.value, run: state.clear});
  return <><details ref={disclosure} className="shrink-0 border-t px-3 py-2 text-xs font-mono">
    <summary className="cursor-pointer focus-visible:outline">Compare a revised take</summary>
    <p className="my-2 text-muted-foreground">Use the owner’s review link for the revised saved take. Source comments keep their original stop and thread identity.</p>
    <form className="flex flex-wrap gap-2" aria-label="Compare a revised take" onSubmit={e => {e.preventDefault();void state.load(url, password).then(() => setPassword(''));}}>
      <Input ref={input} className="min-w-0 flex-1 basis-48" aria-label="Revised take review link" value={url} onChange={e => setUrl(e.target.value)} required />
      {state.needsPassword && <Input type="password" aria-label="Revised review password" className="min-w-0 flex-1 basis-40" value={password} onChange={e => setPassword(e.target.value)} />}
      <Button size="sm" className="min-h-11" disabled={state.working || !url.trim()}>{state.working ? 'Opening revised take…' : state.error ? 'Retry comparison' : 'Compare take'}</Button>
      {state.working && <Button type="button" variant="outline" size="sm" onClick={state.clear}>Cancel comparison</Button>}
    </form>
  </details>{state.error && <p role="alert" className="shrink-0 border-t px-3 py-2 text-xs text-destructive">{state.error}</p>}</>;
}
