import {useCallback,useEffect,useMemo,useRef,useSyncExternalStore} from 'react';
import {useQuery} from '@tanstack/react-query';
import {useAuth} from '@/hooks/use-auth';
import {queryClient} from '@/lib/queryClient';
import {absentCreationSchema,creationOutcomeSchema,sceneCreationSchema,type CreationOutcome,type SceneCreation} from '@shared/scene-creation';
/** What became of the last unconfirmed request, once the server has said so.
 * `unknown`: it was left behind while the server could not be asked. */
export type RecoveredCreation=(CreationOutcome|{state:'unknown'})&{requestId:string;title:string};
/** A request the server refused for certain after its sheet was closed: why, and its choices. */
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
// One slot per account: the unconfirmed request, or the refused one whose
// choices are kept. A refused one is never pending, and a new request replaces it.
const parse=(raw:string|null):{pending:SceneCreation|null;refused:RefusedCreation|null}=>{
 try{
  const {refused:reason,...stored}=JSON.parse(raw??'null');
  const request=sceneCreationSchema.parse(stored);
  return typeof reason==='string'?{pending:null,refused:{request,reason}}:{pending:request,refused:null};
 }catch{return {pending:null,refused:null};}
};
/** Kept separate from breakdown-draft recovery: their identities must never
 * overwrite each other when both free authoring entry points are installed. */
export function useFreeSceneRecovery(){
 const {user}=useAuth();
 const creationKey=`free-scene-creation:${user?.id??'unknown'}`;
 // Read under the current account's key on every render: an effect would
 // expose the previous account's pending request for one render. Old async
 // callbacks keep their own key and cannot clear a new account's state.
 const raw=useSyncExternalStore(subscribe,()=>read(creationKey));
 const recoveredCreation=useSyncExternalStore(subscribe,()=>recovered.get(creationKey)??null);
 const {pending:pendingCreation,refused:refusedCreation}=useMemo(()=>parse(raw),[raw]);
 const activeKey=useRef(creationKey);activeKey.current=creationKey;
 const setPendingCreation=useCallback((value:SceneCreation)=>{
  sessionStorage.setItem(creationKey,JSON.stringify(value));recovered.delete(creationKey);
  changed();
 },[creationKey]);
 /** Whether this request is still the stored one, read now rather than at the last render. */
 const isCreationPending=useCallback((requestId:string)=>parse(read(creationKey)).pending?.requestId===requestId,[creationKey]);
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
  changed();
  void queryClient.invalidateQueries({queryKey:['/api/projects']});
  void queryClient.invalidateQueries({queryKey:['/api/dashboard/scenes']});
  if(outcome.state==='saved')void queryClient.invalidateQueries({queryKey:[`/api/projects/${outcome.scene.projectId}/scenes`]});
 },[creationKey,clearCreation]);
 /** This request's scene is being opened: nothing is left to tell about it, now or later. */
 const openedCreation=useCallback((requestId:string)=>{
  told.add(`${creationKey}:${requestId}`);
  if(recovered.get(creationKey)?.requestId===requestId)recovered.delete(creationKey);
  clearCreation(requestId);changed();
 },[creationKey,clearCreation]);
 /** Refused for certain with no sheet to say so: keep why, and the choices, for the page. */
 const refuseCreation=useCallback((request:SceneCreation,reason:string)=>{
  const found=recovered.get(creationKey);
  const leftUnknown=found?.state==='unknown'&&found.requestId===request.requestId&&!parse(read(creationKey)).pending;
  if(!leftUnknown&&!isCreationPending(request.requestId))return;
  try{sessionStorage.setItem(creationKey,JSON.stringify({...request,refused:reason}));}catch{return;}
  if(leftUnknown)recovered.delete(creationKey);
  changed();
  void queryClient.invalidateQueries({queryKey:['/api/projects']});
 },[creationKey,isCreationPending]);
 const dismissRefused=useCallback(()=>{if(parse(read(creationKey)).refused){sessionStorage.removeItem(creationKey);changed();}},[creationKey]);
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
 return {creationKey,pendingCreation,refusedCreation,refuseCreation,dismissRefused,openedCreation,beginAttempt,attemptsOf,setPendingCreation,isCreationPending,clearCreation,isCreationOwner,recoveredCreation,settleCreation,dismissRecovered};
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
