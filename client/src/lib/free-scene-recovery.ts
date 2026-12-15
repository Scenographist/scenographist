import {useCallback,useMemo,useRef,useState} from 'react';
import {useAuth} from '@/hooks/use-auth';
import {sceneCreationSchema,type SceneCreation} from '@shared/scene-creation';
/** Kept separate from breakdown-draft recovery: their identities must never
 * overwrite each other when both free authoring entry points are installed. */
export function useFreeSceneRecovery(){
 const {user}=useAuth();
 const creationKey=`free-scene-creation:${user?.id??'unknown'}`;
 const stored=useMemo(()=>{
  try{return sceneCreationSchema.parse(JSON.parse(sessionStorage.getItem(creationKey)??'null'));}catch{return null;}
 },[creationKey]);
 const [pending,setPending]=useState<{key:string;value:SceneCreation|null}>(()=>({key:creationKey,value:stored}));
 const activeKey=useRef(creationKey);activeKey.current=creationKey;
 // Derive the new account's value immediately; an effect would expose the
 // previous account's pending request for one render. Old async callbacks
 // retain their own key and cannot clear a new account's recovery state.
 const pendingCreation=pending.key===creationKey?pending.value:stored;
 const setPendingCreation=useCallback((value:SceneCreation|null)=>setPending({key:creationKey,value}),[creationKey]);
 const isCreationOwner=useCallback(()=>activeKey.current===creationKey,[creationKey]);
 return {creationKey,pendingCreation,setPendingCreation,isCreationOwner};
}
