import { describe, expect, it } from 'vitest';
import { BRIEF_EXAMPLE, pieceFromBrief } from '@shared/native/brief';
import { compileNativeRecipe } from '@shared/native/recipe';

const frame = { width: 3, height: 2, depth: 0.1, openingWidth: 2, openingHeight: 1.5 };

describe('one written starter piece (#373)', () => {
  it.each([
    BRIEF_EXAMPLE,
    'A frame 3 m wide, 2 m tall and 10 cm thick, with an opening 2 m wide and 1.5 m high.',
    '3000mm wide 2000mm high 100mm deep doorway with a 200 × 150 cm opening',
  ])('reads the same frame from: %s', text => {
    const piece = pieceFromBrief(text);
    expect(piece).toEqual({ kind: 'frame', sizes: frame });
    const made = compileNativeRecipe({ version: 1, units: 'm', id: 'entry', revision: 0, name: 'Entry', kind: piece.kind, ...piece.sizes });
    // Outer 3 × 2 × 0.1 less the 2 × 1.5 × 0.1 opening.
    expect(made.volumeM3).toBeCloseTo(0.3, 12);
    expect(made.bounds).toEqual({ min: [-1.5, 0, -0.05], max: [1.5, 2, 0.05] });
  });

  it.each([
    ['a wall 4 m wide, 2.5 m high, 12 cm thick', 'panel', { width: 4, height: 2.5, depth: 0.12 }],
    // Nobody groups thousands after a zero, so this can only be a decimal.
    ['panel 1.25 m wide, 2.5 m high, 0.125 m deep', 'panel', { width: 1.25, height: 2.5, depth: 0.125 }],
    ['riser 2 m wide, 2 m deep, 250 mm high', 'platform', { width: 2, height: 0.25, depth: 2 }],
  ])('reads %s', (text, kind, sizes) => {
    expect(pieceFromBrief(text)).toEqual({ kind, sizes });
  });

  it.each([
    ['', /Describe one piece/],
    ['3 m wide, 2 m high, 0.1 m deep', /Name one piece/],
    ['3 m wide, 2 m high, 0.1 m deep panel and platform', /Name one piece/],
    ['3 m wide frame with a 2 x 1.5 m opening', /how high and how deep the frame/],
    ['3 m wide, 2 m high, 0.1 m deep frame', /how wide and how high the opening/],
    ['3 m wide, 2 m high, 0.1 m deep panel with a 2 x 1 m opening', /Only a frame/],
    ['3 m wide, 4 m wide, 2 m high, 0.1 m deep panel', /more than one size wide/],
    ['3 x 2 x 0.1 m panel', /unit and a side/],
    ['3 wide, 2 m high, 0.1 m deep panel', /unit and a side/],
    ['3,5 m wide, 2 m high, 0.1 m deep panel', /unit and a side/],
    ['-3 m wide, 2 m high, 0.1 m deep panel', /unit and a side/],
    ['3 m wide, 2 m high, 0.1 m deep red panel', /Not understood: red/],
    ['3 m wide, 2 m high, 0.1 m deep constructor panel', /Not understood: constructor/],
    ['3 m wide, 2 m high, 0.1 m deep frame with a 3 x 1.5 m opening', /at least 1 mm on every side/],
    // A point before three digits is a thousands separator in much of Europe.
    ['3.000 mm wide, 2.000 mm high, 100 mm deep panel', /3\.000 can be read two ways/],
    ['3.000 m wide, 2 m high, 0.1 m deep panel', /two ways/],
    ['3 m wide, 2 m high, 0.1 m deep frame with a 2.000 x 1.500 mm opening', /two ways/],
    ['3 m wide, 2 m high, 0.1 m deep frame with a 2 x 1.500 m opening', /two ways/],
    ['3 m wide, 2 m high, 0.1 m deep frame with an opening 2.000 mm wide and 1 m high', /two ways/],
    ['1.200.000 mm wide, 2 m high, 0.1 m deep panel', /two ways|unit and a side/],
    ['0 m wide, 2 m high, 0.1 m deep panel', /1 mm to 100 m/],
    ['101 m wide, 2 m high, 0.1 m deep panel', /1 mm to 100 m/],
    ['3 m wide panel '.repeat(30), /300 characters/],
  ])('refuses “%s” with the reason', (text, reason) => {
    expect(() => pieceFromBrief(text)).toThrow(reason);
  });
});
