import {useQuery} from '@tanstack/react-query';
interface Declared {id:string;state:string;reason?:string;message:string}
const useInventory=(enabled=true)=>useQuery<{contract:string;capabilities:Declared[]}>({queryKey:['/api/capabilities'],staleTime:30_000,enabled});
type Inventory=ReturnType<typeof useInventory>;
const declared=(query:Inventory,id:string)=>Array.isArray(query.data?.capabilities)?query.data.capabilities.find(c=>c?.id===id):undefined;
/** What the server says about one capability (#1143); undefined while unknown, unreadable or not listed. */
export function useCapability(id:string,enabled=true){
 const query=useInventory(enabled),capability=declared(query,id);
 return !query.isError && query.data?.contract==='scenographist.capabilities/v1' && typeof capability?.message==='string'?capability:undefined;
}
/** Public capability declaration only; server admission/pricing remain the
 * authority for execution. Unknown/malformed/error states never enable it. */
export function useAssistanceAvailability(){
 const query=useInventory(),capability=declared(query,'analysis.breakdown');
 return {query,available:!query.isError && query.data?.contract==='scenographist.capabilities/v1' && capability?.state==='available',
  reason:!query.isError && typeof capability?.message==='string'?capability.message:'Assistance availability could not be established; free authoring remains available.'};
}
