/** One starter piece from one written sentence (#373). Fixed rules and no model: anything not understood is refused, never guessed. */
import { nativeRecipeSchema, type NativeRecipe } from './recipe';

const KINDS: Record<string, 'panel' | 'frame' | 'platform'> = {
  panel: 'panel', wall: 'panel', flat: 'panel',
  frame: 'frame', doorway: 'frame',
  platform: 'platform', riser: 'platform', plinth: 'platform',
};
const SIDES: Record<string, 'width' | 'height' | 'depth'> = {
  wide: 'width', high: 'height', tall: 'height', deep: 'depth', thick: 'depth',
};
const SAY = { width: 'wide', height: 'high', depth: 'deep' };
const PER_METRE: Record<string, number> = { m: 1, cm: 100, mm: 1000 };
const FILLER = new Set(['a', 'an', 'and', 'the', 'with', 'opening', ',', '.']);
export const BRIEF_EXAMPLE = '3 m wide, 2 m high, 0.1 m deep frame with a 2 x 1.5 m opening';

export type BriefPiece = { kind: 'panel' | 'frame' | 'platform'; sizes: Record<string, number> };
type Sizes = Partial<Record<'width' | 'height' | 'depth', number>>;

const problem = (message: string): never => { throw new Error(message); };
const metres = (value: string, unit: string) => Math.round(Number(value) / PER_METRE[unit] * 1e6) / 1e6;

/** Every word must be used, so a detail that would be ignored is reported instead. */
function readSizes(text: string, opening: boolean): { sizes: Sizes; words: string[] } {
  const sizes: Sizes = {};
  const set = (side: keyof Sizes, value: number) => {
    if (sizes[side] !== undefined) problem(`The ${opening ? 'opening' : 'piece'} has more than one size ${SAY[side]}.`);
    sizes[side] = value;
  };
  const number = '(?<![\\w.,-])(\\d+(?:\\.\\d+)?)', unit = '(mm|cm|m)\\b';
  let rest = text;
  if (opening) rest = rest.replace(new RegExp(`${number}\\s*(?:${unit})?\\s*(?:x|by)\\s*(\\d+(?:\\.\\d+)?)\\s*${unit}`, 'g'), (_, w, wUnit, h, hUnit) => {
    set('width', metres(w, wUnit ?? hUnit));
    set('height', metres(h, hUnit));
    return ' ';
  });
  rest = rest.replace(new RegExp(`${number}\\s*${unit}\\s*(${Object.keys(SIDES).join('|')})\\b`, 'g'), (_, value, unitName, side) => {
    set(SIDES[side], metres(value, unitName));
    return ' ';
  });
  return { sizes, words: rest.match(/[a-z]+|[,.](?=\s|$)|[^\s]+/g) ?? [] };
}

/** Throws an Error whose message says what to change. */
export function pieceFromBrief(raw: string): BriefPiece {
  const text = raw.toLowerCase().replace(/×/g, 'x').trim();
  if (!text) problem(`Describe one piece, for example: ${BRIEF_EXAMPLE}.`);
  if (text.length > 300) problem('Use 300 characters or fewer.');
  const grouped = /(?<![\d.])[1-9]\d{0,2}\.\d{3}(?!\d)/.exec(text);
  if (grouped) problem(`${grouped[0]} can be read two ways. Write 3000 mm or 3 m, with no thousands separator.`);
  const at = /\bopening\b/.test(text) ? /\bwith\b|\bopening\b/.exec(text)!.index : text.length;
  const main = readSizes(text.slice(0, at), false), hole = readSizes(text.slice(at), true);
  const words = [...main.words, ...hole.words];
  const named = words.filter(word => Object.hasOwn(KINDS, word));
  const unknown = words.filter(word => !Object.hasOwn(KINDS, word) && !FILLER.has(word));
  if (unknown.length) {
    problem(unknown.some(word => /\d/.test(word))
      ? 'Give every size a unit and a side, for example “2 m high”. Write decimals with a point.'
      : `Not understood: ${unknown.slice(0, 3).join(', ')}. Use only the piece and its sizes.`);
  }
  if (named.length !== 1) problem('Name one piece: a panel, a frame or a platform.');
  const kind = KINDS[named[0]];
  const missing = (sizes: Sizes, sides: (keyof Sizes)[]) => sides.filter(side => sizes[side] === undefined).map(side => SAY[side]);
  const lacks = missing(main.sizes, ['width', 'height', 'depth']);
  if (lacks.length) problem(`Say how ${lacks.join(' and how ')} the ${named[0]} is.`);
  if (kind !== 'frame' && at < text.length) problem('Only a frame has an opening.');
  if (kind === 'frame') {
    const holeLacks = missing(hole.sizes, ['width', 'height']);
    if (holeLacks.length) problem(`Say how ${holeLacks.join(' and how ')} the opening is.`);
    if (hole.sizes.depth !== undefined) problem('The opening goes right through, so it has no depth.');
  }
  const sizes: Record<string, number> = {
    ...main.sizes, ...(kind === 'frame' ? { openingWidth: hole.sizes.width!, openingHeight: hole.sizes.height! } : {}),
  };
  const checked = nativeRecipeSchema.safeParse({ version: 1, units: 'm', id: 'piece', revision: 0, name: 'Piece', kind, ...sizes } as NativeRecipe);
  if (!checked.success) {
    const { code, message } = checked.error.issues[0];
    problem(code === 'custom' ? `${message}.` : 'Each size must be from 1 mm to 100 m.');
  }
  return { kind, sizes };
}
