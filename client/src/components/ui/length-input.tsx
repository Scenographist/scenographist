import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { Input } from './input';
import { useDisplayUnits } from '@/lib/units';
import { lengthInput, parseLength, readableNumber, settleLength, type DisplayUnits } from '@shared/units';

/** Convert only an intentional, valid edit. Never save a rounded readout on
 * blur, preference changes, remounts or rerenders. Bounds are canonical metres.
 * `positive` is for sizes: any length above zero is accepted, however small. */
export function LengthInput({ value, onCommit, onDraft, typed, noteId, onEmpty, units: explicit, min, max, positive, ...props }: Omit<ComponentProps<typeof Input>, 'value'|'defaultValue'|'onChange'|'onBlur'|'type'|'min'|'max'> & {
  value: number | undefined; onCommit: (metres: number) => void;
  /** What the text means as it is typed: metres, null while it is not a length in bounds,
   * or undefined while it is empty in a field that may be (`onEmpty`). */
  onDraft?: (metres: number | null | undefined) => void;
  /** Text to go on with, typed in a field that stood elsewhere before the layout changed. */
  typed?: string;
  /** Where the page itself says what is wrong as it is typed. The field then adds no line, which would move
   * what is beside it from under a press. */
  noteId?: string;
  onEmpty?: () => void; units?: DisplayUnits; min?: number; max?: number; positive?: boolean;
}) {
  const current = useDisplayUnits(), units = explicit ?? current;
  const initial = value === undefined ? '' : lengthInput(positive ? value : settleLength(value), units), id = useId();
  const ref = useRef<HTMLInputElement>(null);
  const goesOn = useRef(typed !== undefined);
  const [draft, setDraft] = useState(typed ?? initial), [error, setError] = useState('');
  // A phone's number keys have no minus, no letters and no foot marks: only for a size in metres. In many
  // languages their one decimal mark is a comma.
  const digits = units === 'metric' && !!positive;
  const parse = (text: string) => parseLength(digits ? text.trim().replace(/^(\d*),(\d*)$/, '$1.$2') : text, units);
  const outside = (v: number) => (positive && v <= 0) || (min !== undefined && v < min) || (max !== undefined && v > max);
  const read = (text: string) => {
    if (!text.trim() && onEmpty) return undefined;
    const v = parse(text);
    // As on blur, the shown length written another way still means the stored value.
    if (value !== undefined && (text === initial || (v !== null && v === parseLength(initial, units)))) return value;
    return v === null || outside(v) ? null : v;
  };
  useEffect(() => { if (goesOn.current) { goesOn.current = false; return; } setDraft(initial); setError(''); ref.current?.setCustomValidity(''); }, [initial, units]);
  return <>
    <Input {...props} ref={ref} type="text" inputMode={digits ? 'decimal' : 'text'} value={draft} aria-invalid={!!error} aria-describedby={error ? noteId ?? id : props['aria-describedby']}
      title={units === 'imperial' ? 'Feet & inches; bare numbers are feet. Explicit m, cm, mm, ft and in are accepted.' : 'Metres; explicit m, cm, mm, ft and in are accepted.'}
      onChange={e => { setDraft(e.target.value); onDraft?.(read(e.target.value)); setError(''); e.currentTarget.setCustomValidity(''); }}
      onBlur={e => {
        const text = e.target.value;
        if (text === initial) return;
        if (!text.trim() && onEmpty) { onEmpty(); setError(''); return; }
        const v = parse(text);
        // The same length written another way ("3" and "3.00 m") is not an edit.
        if (v !== null && v === parseLength(initial, units)) { setDraft(initial); setError(''); return; }
        if (v === null || outside(v)) {
          e.currentTarget.setCustomValidity('Enter a valid length within the allowed bounds.');
          const bound = (metres: number) => units === 'metric' ? `${lengthInput(metres)} m` : lengthInput(metres, units);
          setError(v === null ? 'Enter a valid length, e.g. 1.25 m or 4\' 1/2".'
            : positive && v <= 0 ? `Length must be more than 0, for example ${units === 'metric' ? '0.5 m or 5 mm' : '2\' 6" or 1/8"'}.`
            : `Length must be ${min === undefined ? '' : `at least ${bound(min)}`}${min !== undefined && max !== undefined ? ' and ' : ''}${max === undefined ? '' : `at most ${bound(max)}`}.`);
          return;
        }
        setDraft(lengthInput(v, units));
        if (v !== value) onCommit(v);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === 'Escape') { e.currentTarget.value = initial; e.currentTarget.setCustomValidity(''); setDraft(initial); onDraft?.(onEmpty ? value : value ?? null); setError(''); e.currentTarget.blur(); }
        props.onKeyDown?.(e);
      }} />
    {error && !noteId && <span id={id} role="alert" className="text-xs text-destructive">{error}</span>}
  </>;
}

/** A plain number, such as degrees, with the same rule: show it readably and
 * write only what someone actually changed. */
export function DecimalInput({ value, onCommit, ...props }: Omit<ComponentProps<typeof Input>, 'value'|'defaultValue'|'onChange'|'onBlur'|'type'> & {
  value: number; onCommit: (value: number) => void;
}) {
  const settled = settleLength(value), shown = readableNumber(settled);
  return <Input {...props} key={value} type="number" defaultValue={shown}
    onBlur={e => { const next = e.target.valueAsNumber; if (Number.isFinite(next) && next !== shown) onCommit(next); }} />;
}
