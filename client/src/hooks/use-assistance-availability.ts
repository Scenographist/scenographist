import {useQuery} from '@tanstack/react-query';
/** Public capability declaration only; server admission/pricing remain the
 * authority for execution. Unknown/malformed/error states never enable it. */
export function useAssistanceAvailability(){
 const query=useQuery<{contract:string;capabilities:{id:string;state:string;message:string}[]}>({queryKey:['/api/capabilities'],staleTime:30_000});
 const capability=Array.isArray(query.data?.capabilities)?query.data.capabilities.find(c=>c?.id==='analysis.breakdown'):undefined;
 return {query,available:!query.isError && query.data?.contract==='scenographist.capabilities/v1' && capability?.state==='available',
  reason:!query.isError && typeof capability?.message==='string'?capability.message:'Assistance availability could not be established; free authoring remains available.'};
}
