import {useState} from 'react';
import {useAuth} from '@/hooks/use-auth';
import {sceneCreationSchema,type SceneCreation} from '@shared/scene-creation';
/** Kept separate from breakdown-draft recovery: their identities must never
 * overwrite each other when both free authoring entry points are installed. */
export function useFreeSceneRecovery(){
 const {user}=useAuth();
 const creationKey=`free-scene-creation:${user?.id??'unknown'}`;
 const [pendingCreation,setPendingCreation]=useState<SceneCreation|null>(()=>{
  try{return sceneCreationSchema.parse(JSON.parse(sessionStorage.getItem(creationKey)??'null'));}catch{return null;}
 });
 return {creationKey,pendingCreation,setPendingCreation};
}
