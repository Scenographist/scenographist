import { simplifyLod, type LodInput } from './lod-core';
const worker=self as unknown as {onmessage:((event:MessageEvent<{id:number;input:LodInput}>)=>void)|null;postMessage:(value:unknown,transfer:Transferable[])=>void};
worker.onmessage=async({data})=>{
  try {
    const output=await simplifyLod(data.input);
    worker.postMessage({id:data.id,output},[output.indices.buffer,...output.attributes.map(a=>a.values.buffer)]);
  } catch(error) {worker.postMessage({id:data.id,error:error instanceof Error?error.message:'Simplification failed'},[]);}
};
