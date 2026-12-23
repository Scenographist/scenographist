import { describe, expect, it } from 'vitest';
import { displayUnitsFor, feetInches, formatLengthIn, formatArea, formatVolume, lengthInput, parseLength, METRES_PER_INCH, METRES_PER_FOOT } from '../../shared/units';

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
