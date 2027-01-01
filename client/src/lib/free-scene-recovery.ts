import {useCallback,useEffect,useMemo,useRef,useSyncExternalStore} from 'react';
import {useQuery} from '@tanstack/react-query';
import {useAuth} from '@/hooks/use-auth';
import {queryClient} from '@/lib/queryClient';
import {keptBriefUsed,keptProjectMade} from '@/lib/kept-brief';
import {absentCreationSchema,creationOutcomeSchema,sceneCreationSchema,type CreationOutcome,type SceneCreation} from '@shared/scene-creation';
/** What became of the last unconfirmed request, once the server has said so.
 * `unknown`: it was left behind while the server could not be asked. */
export type RecoveredCreation=(CreationOutcome|{state:'unknown'})&{requestId:string;title:string};
/** A request the server refused for certain: why, and its choices. */
export type RefusedCreation={request:SceneCreation;reason:string};
// One store per tab: the New scene sheet and the notice on the page behind it
// must agree at once on what is still unconfirmed (#543).
const listeners=new Set<()=>void>();
const recovered=new Map<string,RecoveredCreation>();
// Requests whose answer was already told: a slow reply does not tell it again.
const told=new Set<string>();
// What this tab has sent for a request. One attempt's answer says nothing
// certain about the request while another is on its way or lost its reply.
const attempts=new Map<string,{sending:number;lost:boolean}>();
let openSheets=0;
const changed=()=>listeners.forEach(listener=>listener());
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
const read=(key:string)=>{try{return sessionStorage.getItem(key);}catch{return null;}};
const parse=(raw:string|null):SceneCreation|null=>{try{return sceneCreationSchema.parse(JSON.parse(raw??'null'));}catch{return null;}};
// Refused requests have a slot of their own, newest first: another scene that
// is sent, saved or refused never takes the place of choices that are kept.
const parseRefused=(raw:string|null):RefusedCreation[]=>{
 try{
  return (JSON.parse(raw??'[]') as RefusedCreation[]).map(({request,reason})=>({request:sceneCreationSchema.parse(request),reason:String(reason)}));
 }catch{return [];}
};
/** Kept separate from breakdown-draft recovery: their identities must never
 * overwrite each other when both free authoring entry points are installed. */
export function useFreeSceneRecovery(){
 const {user}=useAuth();
 const creationKey=`free-scene-creation:${user?.id??'unknown'}`;
 const refusedKey=`refused-scene-creations:${user?.id??'unknown'}`;
 // Read under the current account's key on every render: an effect would
 // expose the previous account's pending request for one render. Old async
 // callbacks keep their own key and cannot clear a new account's state.
 const raw=useSyncExternalStore(subscribe,()=>read(creationKey));
 const recoveredCreation=useSyncExternalStore(subscribe,()=>recovered.get(creationKey)??null);
 const rawRefused=useSyncExternalStore(subscribe,()=>read(refusedKey));
 const pendingCreation=useMemo(()=>parse(raw),[raw]);
 const refusedCreations=useMemo(()=>parseRefused(rawRefused),[rawRefused]);
 const activeKey=useRef(creationKey);activeKey.current=creationKey;
 /** Drop a refused request and its choices: dismissed, or sent again as a new one. */
 const dismissRefused=useCallback((requestId:string)=>{
  const all=parseRefused(read(refusedKey)),left=all.filter(({request})=>request.requestId!==requestId);
  if(left.length===all.length)return;
  if(left.length)sessionStorage.setItem(refusedKey,JSON.stringify(left));else sessionStorage.removeItem(refusedKey);
  changed();
 },[refusedKey]);
 /** `replaces`: the refused request whose choices were sent again as this one. */
 const setPendingCreation=useCallback((value:SceneCreation,replaces?:string)=>{
  sessionStorage.setItem(creationKey,JSON.stringify(value));recovered.delete(creationKey);
  if(replaces)dismissRefused(replaces);
  changed();
 },[creationKey,dismissRefused]);
 /** Whether this request is still the stored one, read now rather than at the last render. */
 const isCreationPending=useCallback((requestId:string)=>parse(read(creationKey))?.requestId===requestId,[creationKey]);
 /** Drop this request. Replies can arrive out of order, so an answer for one
  * request never drops another that is still unconfirmed. */
 const clearCreation=useCallback((requestId:string)=>{
  if(isCreationPending(requestId)){sessionStorage.removeItem(creationKey);changed();}
 },[creationKey,isCreationPending]);
 /** This request's outcome is as known as it will be: drop it and keep that to show. */
 const settleCreation=useCallback((outcome:CreationOutcome|{state:'unknown'},request:SceneCreation)=>{
  clearCreation(request.requestId);
  const answer=`${creationKey}:${request.requestId}`;
  if(!told.has(answer))
   recovered.set(creationKey,{...outcome,requestId:request.requestId,title:outcome.state==='saved'?outcome.scene.title:request.title});
  if(outcome.state!=='unknown')told.add(answer);
  if(outcome.state==='saved'){
   keptBriefUsed(user?.id,request.brief);
   if(request.project.kind==='new')keptProjectMade(user?.id,request.project.title,outcome.scene.projectId);
  }
  changed();
  void queryClient.invalidateQueries({queryKey:['/api/projects']});
  void queryClient.invalidateQueries({queryKey:['/api/dashboard/scenes']});
  void queryClient.invalidateQueries({queryKey:['/api/dashboard/scene-titles']});
  if(outcome.state==='saved')void queryClient.invalidateQueries({queryKey:[`/api/projects/${outcome.scene.projectId}/scenes`]});
 },[creationKey,clearCreation,user?.id]);
 /** This request's scene is being opened: nothing is left to tell about it, now or later. */
 const openedCreation=useCallback((requestId:string)=>{
  told.add(`${creationKey}:${requestId}`);
  if(recovered.get(creationKey)?.requestId===requestId)recovered.delete(creationKey);
  clearCreation(requestId);changed();
 },[creationKey,clearCreation]);
 /** Refused for certain: it is no longer pending, and the page keeps why and
  * its choices until they are sent again or dismissed, also after the sheet closes. */
 const refuseCreation=useCallback((request:SceneCreation,reason:string)=>{
  if(told.has(`${creationKey}:${request.requestId}`))return;
  const others=parseRefused(read(refusedKey)).filter(other=>other.request.requestId!==request.requestId);
  // Not stored, it stays unconfirmed: a second try is safe, lost choices are not.
  try{sessionStorage.setItem(refusedKey,JSON.stringify([{request,reason},...others]));}catch{return;}
  if(recovered.get(creationKey)?.requestId===request.requestId)recovered.delete(creationKey);
  clearCreation(request.requestId);changed();
  void queryClient.invalidateQueries({queryKey:['/api/projects']});
 },[creationKey,refusedKey,clearCreation]);
 /** Count one more attempt of this request; call the result once its reply is
  * read (`answered`) or known to be missing. `sentBefore`: it was already stored. */
 const beginAttempt=useCallback((requestId:string,sentBefore:boolean)=>{
  const key=`${creationKey}:${requestId}`;
  // Stored, but not sent by this page load: how that attempt ended is not known.
  const all=attempts.get(key)??{sending:0,lost:sentBefore};
  attempts.set(key,all);all.sending++;changed();
  let ended=false;
  return (answered:boolean)=>{
   if(ended)return;
   ended=true;all.sending--;all.lost||=!answered;changed();
  };
 },[creationKey]);
 /** The attempts of this request that are still unanswered, read now. */
 const attemptsOf=useCallback((requestId:string)=>{
  const all=attempts.get(`${creationKey}:${requestId}`);
  return {sending:!!all?.sending,lost:!!all?.lost};
 },[creationKey]);
 const dismissRecovered=useCallback(()=>{recovered.delete(creationKey);changed();},[creationKey]);
 const isCreationOwner=useCallback(()=>activeKey.current===creationKey,[creationKey]);
 return {creationKey,pendingCreation,refusedCreations,refuseCreation,dismissRefused,openedCreation,beginAttempt,attemptsOf,setPendingCreation,isCreationPending,clearCreation,isCreationOwner,recoveredCreation,settleCreation,dismissRecovered};
}
/** Ask the server whether this request committed. `none`: this account has no
 * saved scene for it. Rejects when there is no answer, or when the browser is
 * now signed in to another account, so the caller still does not know. */
export async function lookUpCreation(requestId:string,accountId:string|undefined):Promise<CreationOutcome|{state:'none'}>{
 const response=await fetch(`/api/scene-creations/${encodeURIComponent(requestId)}`,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(10_000)});
 if(response.status===404){
  const refusal=absentCreationSchema.safeParse(await response.json());
  if(refusal.success&&refusal.data.details.account===accountId)return {state:'none'};
 }
 if(!response.ok)throw new Error(`The creation could not be checked (${response.status})`);
 return creationOutcomeSchema.parse(await response.json());
}
/** `sending`: an attempt is still on its way, so finding no scene yet says nothing. */
export type CreationCheck='sending'|'checking'|'none'|'unknown';
/** Settle an unconfirmed request from the server's own record while `active`.
 * It only reads; nothing is sent again without the person's action. */
export function useCreationCheck(active:boolean):CreationCheck{
 const {user}=useAuth();
 const {pendingCreation,settleCreation,attemptsOf}=useFreeSceneRecovery();
 const requestId=pendingCreation?.requestId;
 const sending=useSyncExternalStore(subscribe,()=>!!requestId&&attemptsOf(requestId).sending);
 const {data,isFetching}=useQuery({
  // Asked again once nothing is on its way: the earlier answer may be too early.
  queryKey:['/api/scene-creations',user?.id,requestId,sending],queryFn:()=>lookUpCreation(requestId!,user?.id),
  enabled:active&&!!requestId&&!!user,staleTime:0,gcTime:0,retry:false,
 });
 useEffect(()=>{
  if(active&&pendingCreation&&data&&data.state!=='none')settleCreation(data,pendingCreation);
 },[active,data,pendingCreation,settleCreation]);
 return sending?'sending':isFetching?'checking':data?.state==='none'?'none':'unknown';
}
/** Held by the open New scene sheet, which speaks for the request meanwhile. */
export function useCreationSheetOpen(){
 useEffect(()=>{openSheets++;changed();return()=>{openSheets--;changed();};},[]);
}
export const useIsCreationSheetOpen=()=>useSyncExternalStore(subscribe,()=>openSheets>0);
