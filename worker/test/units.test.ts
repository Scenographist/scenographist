import { describe, expect, it } from 'vitest';
import { displayUnitsFor, feetInches, formatLengthIn, formatArea, formatVolume, lengthInput, parseLength, settleLength, METRES_PER_INCH, METRES_PER_FOOT } from '../../shared/units';

describe('canonical metre input boundaries', () => {
  it.each([
    ['1 m 25 cm',1.25], ['-5\' 6 1/2"',-66.5*.0254], ['5\'-6 1/2"',66.5*.0254],
    ['3/8 in',.375*.0254], ['½ in',.5*.0254], ['2½ inches',2.5*.0254], ['−2′ 3″',-27*.0254],
    ['1e-9 m',1e-9], ['250 mm',.25], ['+1m 3/8in',1+.375*.0254],
  ])('accepts %s', (text, metres) => expect(parseLength(text as string)).toBeCloseTo(metres as number,12));
  it.each(['', ' ', '1/0 in','2 3/2 in','1..2 m','1 m junk','1 m -2 cm','1 m +2 cm','NaN','Infinity','1e309 m','1 m²','1 ft 3','1,234 m','1 / 2 in','1m;alert(1)'])('rejects malformed or ambiguous %j', value => expect(parseLength(value)).toBeNull());
  it('interprets bare inputs by the labelled display preference', () => {
    expect(parseLength('3.5')).toBe(3.5);
    expect(parseLength('3.5','imperial')).toBe(3.5*METRES_PER_FOOT);
    expect(parseLength('3.5 m','imperial')).toBe(3.5);
    expect(Object.is(parseLength('-0'),-0)).toBe(false);
  });
  it.each([0,-0,1e-9,-.0001,.0185,-.3048,1/3,1234.56789,1e12,-1e20])('round trips editable metre and imperial text for %s', value => {
    for(const units of ['metric','imperial'] as const) {
      const parsed=parseLength(lengthInput(value,units),units)!;
      expect(Math.abs(parsed-value)).toBeLessThanOrEqual(Math.max(1e-15,Math.abs(value)*1e-14));
    }
  });
  it('bounds fractional readout rounding and carries inches across feet', () => {
    expect(feetInches(11.999*METRES_PER_INCH)).toBe(`1' 0"`);
    expect(feetInches(-.3048)).toBe(`-1' 0"`);
    for(let i=-1000;i<=1000;i++) {
      const v=i/137;
      expect(Math.abs(parseLength(feetInches(v))!-v)).toBeLessThanOrEqual(METRES_PER_INCH/16+1e-12);
    }
  });
  it('does not accumulate display quantization through repeated translations and resizing', () => {
    const originalPosition=-Math.PI/7, originalWidth=.0185;
    let position=originalPosition, width=originalWidth;
    for(let i=0;i<1000;i++) {
      position=parseLength(lengthInput(position+METRES_PER_FOOT,'imperial'),'imperial')!;
      position=parseLength(lengthInput(position-METRES_PER_FOOT,'metric'),'metric')!;
      width=parseLength(lengthInput(width*1.25,'imperial'),'imperial')!;
      width=parseLength(lengthInput(width/1.25,'metric'),'metric')!;
    }
    expect(position).toBeCloseTo(originalPosition,12);
    expect(width).toBeCloseTo(originalWidth,12);
  });
});
it('distinguishes position/length, area and volume; preserves tiny nonzero values', () => {
  expect(formatLengthIn(-2)).toBe('-2.0 m');
  expect(formatLengthIn(.000001)).toContain('mm');
  expect(formatLengthIn(1e-9,'imperial')).not.toBe(`0' 0"`);
  expect(formatArea(1)).toBe('1.00 m²');
  expect(formatArea(1,'imperial')).toBe('10.76 ft²');
  expect(formatVolume(1)).toBe('1.00 m³');
  expect(formatVolume(1,'imperial')).toBe('35.31 ft³');
  expect(formatLengthIn(Infinity)).toBe('—');
  expect(displayUnitsFor({settings:{'lens-arch':{units:'imperial'}}})).toBe('imperial');
});

describe('readable editable values (#840)', () => {
  it('hides arithmetic residue and nothing larger than half a picometre', () => {
    expect(lengthInput(2.9999999999999996)).toBe('3');
    expect(lengthInput(0.1 + 0.2)).toBe('0.3');
    // Residue left by cancelling a large offset is bigger than one float step.
    expect(lengthInput(1000.1 - 1000)).toBe('0.1');
    expect(lengthInput(-(1.1 + 2.2))).toBe('-3.3');
    // Real differences stay visible: 1 nm, 1 pm and a non-terminating value.
    expect(lengthInput(3.000000001)).toBe('3.000000001');
    expect(lengthInput(3 - 1e-12)).toBe('2.999999999999');
    expect(lengthInput(1 / 3)).toBe('0.333333333333333');
    for (const v of [1e-6, 1e-9, 1e-12, Number.MIN_VALUE]) expect(parseLength(lengthInput(v))).toBe(v);
  });
  it('never reads whole feet as twelve inches', () => {
    for (let feet = 1; feet <= 400; feet++) for (const step of [-1, 0, 1]) {
      const v = feet * METRES_PER_FOOT * (1 + step * Number.EPSILON);
      expect(lengthInput(v, 'imperial')).toBe(`${feet}' 0"`);
      expect(lengthInput(-v, 'imperial')).toBe(`-${feet}' 0"`);
    }
    expect(lengthInput(66.5 * METRES_PER_INCH, 'imperial')).toBe(`5' 6.5"`);
  });
  it('stays within the documented tolerance in every unit and size', () => {
    let seed = 840; const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    for (let i = 0; i < 4000; i++) {
      const v = (random() - 0.5) * 10 ** (Math.floor(random() * 15) - 9);
      for (const units of ['metric', 'imperial'] as const)
        expect(Math.abs(parseLength(lengthInput(v, units), units)! - v)).toBeLessThanOrEqual(Math.max(5.1e-13, Math.abs(v) * 1e-14));
    }
  });
  it('shows cm, mm, feet and inch entries as the same readable metres', () => {
    for (const [text, shown] of [['290 cm', '2.9'], ['1100 mm', '1.1'], ["1' 0\"", '0.3048'], ['7 in', '0.1778'], ['-12.5 cm', '-0.125']])
      expect(lengthInput(parseLength(text)!)).toBe(shown);
  });
  it('settles a coordinate at zero but keeps every size', () => {
    expect(settleLength(0.15 + 0.15 - 0.3 + 2.8e-17)).toBe(0);
    expect(settleLength(-1e-12)).toBe(-1e-12);
    expect(formatLengthIn(1e-6)).toBe('0.001 mm');
    expect(formatLengthIn(1e-13)).not.toMatch(/^0(\.0+)? /);
  });
});
