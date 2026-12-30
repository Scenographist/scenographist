/** Explicit line recipe, not natural-language inference or verified geometry. */
import { breakdownRowInputSchema, normalizeBreakdownRows } from './breakdown';
import { proposalSchema, type Proposal } from './breakdown-proposal';
import { parseLength } from './units';
export const DETERMINISTIC_BREAKDOWN = 'explicit-lines/v1';
export const THREE_ROOM_BRIEF = [
  'room: Entrance | set | 1 | 4m x 3m x 3m | painted plywood',
  'room: Projection | set | 1 | 6m x 4m x 3m | black fabric',
  'room: Quiet exit | set | 1 | 4m x 3m x 3m | painted plywood',
].join('\n');
/** W × D × H, each with explicit units. Missing scale refuses rather than
 * inventing dimensions. Repeated labels retain separate position-based IDs. */
export function deterministicBreakdown(brief: string) {
  if (!brief.trim() || brief.length > 20000) throw new Error('Enter one explicit recipe line per element (at most 20,000 characters)');
  const rows: ReturnType<typeof breakdownRowInputSchema.parse>[] = [];
  const proposal: Proposal = { version:1, rooms:[], objects:[], ambience:[], cues:[] };
  let offset = 0;
  const lines = brief.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    const start = offset; offset += raw.length + 1;
    if (!raw.trim()) continue;
    const parts = raw.trim().split('|').map(s=>s.trim());
    const fail = () => new Error(`Line ${index+1}: use Name | set/prop/light/people | quantity | width x depth x height (each with units) | material. Missing dimensions stay unresolved; use manual editing instead.`);
    if (parts.length !== 5 || !/^\d+$/.test(parts[2])) throw fail();
    const dimensions = parts[3].split(/\s*[x×]\s*/i);
    if (dimensions.length !== 3 || dimensions.some(d=>!/(?:mm|cm|m|metres?|meters?|ft|feet|foot|in|inches|inch|'|"|′|″)\s*$/i.test(d))) throw fail();
    const lengths = dimensions.map(d=>parseLength(d));
    const isRoom = /^room:\s*/i.test(parts[0]);
    const label = parts[0].replace(/^room:\s*/i,'');
    const parsed = breakdownRowInputSchema.safeParse({element:label,type:parts[1],quantity:Number(parts[2]),
      size:{width:lengths[0],depth:lengths[1],height:lengths[2]},material:parts[4],sourcePhrase:raw,
      assumedSize:{}}); // Every size is in the line.
    if (!parsed.success || (isRoom && (parts[1] !== 'set' || Number(parts[2]) !== 1))) throw fail();
    const row = rows.length; rows.push(parsed.data);
    if (isRoom) {
      const id = `room-line-${index+1}`, source={start,end:start+raw.length};
      const dim=(value:number)=>({value,basis:'supplied' as const,source});
      proposal.rooms.push({id,label,width:dim(lengths[0]!),depth:dim(lengths[1]!),height:dim(lengths[2]!),source});
      proposal.objects.push({row,roomId:id});
    } else proposal.objects.push({row,roomId:null});
  }
  if (!rows.length) throw new Error('Enter at least one explicit element');
  // Also enforces total object limits. Positions remain the existing layout's
  // suggestions, not a surveyed room assembly or a safety assessment.
  normalizeBreakdownRows(rows,brief);
  return {rows,proposal:proposalSchema.parse(proposal)};
}
