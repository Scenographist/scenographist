import {useCallback,useEffect,useMemo,useRef,useSyncExternalStore} from 'react';
import {useQuery} from '@tanstack/react-query';
import {useAuth} from '@/hooks/use-auth';
import {queryClient} from '@/lib/queryClient';
import {creationOutcomeSchema,sceneCreationSchema,type CreationOutcome,type SceneCreation} from '@shared/scene-creation';
/** What became of the last unconfirmed request, once the server has said so. */
export type RecoveredCreation=CreationOutcome&{title:string};
// One store per tab: the New scene sheet and the notice on the page behind it
// must agree at once on what is still unconfirmed (#543).
const listeners=new Set<()=>void>();
const recovered=new Map<string,RecoveredCreation>();
let openSheets=0;
const changed=()=>listeners.forEach(listener=>listener());
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
const read=(key:string)=>{try{return sessionStorage.getItem(key);}catch{return null;}};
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
 const pendingCreation=useMemo(()=>{
  try{return sceneCreationSchema.parse(JSON.parse(raw??'null'));}catch{return null;}
 },[raw]);
 const activeKey=useRef(creationKey);activeKey.current=creationKey;
 const setPendingCreation=useCallback((value:SceneCreation|null)=>{
  if(value){sessionStorage.setItem(creationKey,JSON.stringify(value));recovered.delete(creationKey);}
  else sessionStorage.removeItem(creationKey);
  changed();
 },[creationKey]);
 /** The server answered for this request: drop it and keep the answer to show. */
 const settleCreation=useCallback((outcome:CreationOutcome,request:SceneCreation)=>{
  sessionStorage.removeItem(creationKey);
  recovered.set(creationKey,{...outcome,title:outcome.state==='saved'?outcome.scene.title:request.title});
  changed();
  void queryClient.invalidateQueries({queryKey:['/api/projects']});
  void queryClient.invalidateQueries({queryKey:['/api/dashboard/scenes']});
  if(outcome.state==='saved')void queryClient.invalidateQueries({queryKey:[`/api/projects/${outcome.scene.projectId}/scenes`]});
 },[creationKey]);
 const dismissRecovered=useCallback(()=>{recovered.delete(creationKey);changed();},[creationKey]);
 const isCreationOwner=useCallback(()=>activeKey.current===creationKey,[creationKey]);
 return {creationKey,pendingCreation,setPendingCreation,isCreationOwner,recoveredCreation,settleCreation,dismissRecovered};
}
/** Ask the server whether this request committed. `none`: it has no saved
 * scene for it. Rejects when there is no answer, so the caller still does not know. */
export async function lookUpCreation(requestId:string):Promise<CreationOutcome|{state:'none'}>{
 const response=await fetch(`/api/scene-creations/${encodeURIComponent(requestId)}`,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(10_000)});
 if(response.status===404)return {state:'none'};
 if(!response.ok)throw new Error(`The creation could not be checked (${response.status})`);
 return creationOutcomeSchema.parse(await response.json());
}
export type CreationCheck='checking'|'none'|'unknown';
/** Settle an unconfirmed request from the server's own record while `active`.
 * It only reads; nothing is sent again without the person's action. */
export function useCreationCheck(active:boolean):CreationCheck{
 const {user}=useAuth();
 const {pendingCreation,settleCreation}=useFreeSceneRecovery();
 const requestId=pendingCreation?.requestId;
 const {data,isFetching}=useQuery({
  queryKey:['/api/scene-creations',user?.id,requestId],queryFn:()=>lookUpCreation(requestId!),
  enabled:active&&!!requestId&&!!user,staleTime:0,gcTime:0,retry:false,
 });
 useEffect(()=>{
  if(active&&pendingCreation&&data&&data.state!=='none')settleCreation(data,pendingCreation);
 },[active,data,pendingCreation,settleCreation]);
 return isFetching?'checking':data?.state==='none'?'none':'unknown';
}
/** Held by the open New scene sheet, which speaks for the request meanwhile. */
export function useCreationSheetOpen(){
 useEffect(()=>{openSheets++;changed();return()=>{openSheets--;changed();};},[]);
}
export const useIsCreationSheetOpen=()=>useSyncExternalStore(subscribe,()=>openSheets>0);
