import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { usePlanFirstDock } from './plan-first-dock';

it('keeps the legacy default and gives an untouched preset a collapsed dock', () => {
  const h = renderHook(({plan}) => usePlanFirstDock(plan), {initialProps:{plan:false}});
  expect(h.result.current[0]).toBe(true);
  h.rerender({plan:true});expect(h.result.current[0]).toBe(false);
  h.rerender({plan:false});expect(h.result.current[0]).toBe(true);
});
it('preserves explicit choices and stable shortcut dispatch through preference changes', () => {
  const h = renderHook(({plan}) => usePlanFirstDock(plan), {initialProps:{plan:true}});
  const toggle = h.result.current[1];
  act(() => toggle(value => !value));expect(h.result.current[0]).toBe(true);
  h.rerender({plan:false});h.rerender({plan:true});
  expect(h.result.current[0]).toBe(true);expect(h.result.current[1]).toBe(toggle);
  act(() => { toggle(value => !value);toggle(value => !value); });
  expect(h.result.current[0]).toBe(true);
  act(() => toggle(false));h.rerender({plan:false});
  expect(h.result.current[0]).toBe(false);
});
