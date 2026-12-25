import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { Input } from './input';
import { useDisplayUnits } from '@/lib/units';
import { lengthInput, parseLength, type DisplayUnits } from '@shared/units';

/** Convert only an intentional, valid edit. Never save a rounded readout on
 * blur, preference changes, remounts or rerenders. Bounds are canonical metres. */
export function LengthInput({ value, onCommit, onDraft, onEmpty, units: explicit, min, max, ...props }: Omit<ComponentProps<typeof Input>, 'value'|'defaultValue'|'onChange'|'onBlur'|'type'|'min'|'max'> & {
  value: number | undefined; onCommit: (metres: number) => void;
  /** What the text means as it is typed: metres, or null while it is not a length in bounds. */
  onDraft?: (metres: number | null) => void;
  onEmpty?: () => void; units?: DisplayUnits; min?: number; max?: number;
}) {
  const current = useDisplayUnits(), units = explicit ?? current;
  const initial = value === undefined ? '' : lengthInput(value, units), id = useId();
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(initial), [error, setError] = useState('');
  const read = (text: string) => {
    if (text === initial && value !== undefined) return value;
    const v = parseLength(text, units);
    return v === null || (min !== undefined && v < min) || (max !== undefined && v > max) ? null : v;
  };
  useEffect(() => { setDraft(initial); setError(''); ref.current?.setCustomValidity(''); }, [initial, units]);
  return <>
    <Input {...props} ref={ref} type="text" inputMode="text" value={draft} aria-invalid={!!error} aria-describedby={error ? id : props['aria-describedby']}
      title={units === 'imperial' ? 'Feet & inches; bare numbers are feet. Explicit m, cm, mm, ft and in are accepted.' : 'Metres; explicit m, cm, mm, ft and in are accepted.'}
      onChange={e => { setDraft(e.target.value); onDraft?.(read(e.target.value)); setError(''); e.currentTarget.setCustomValidity(''); }}
      onBlur={e => {
        const text = e.target.value;
        if (text === initial) return;
        if (!text.trim() && onEmpty) { onEmpty(); setError(''); return; }
        const v = parseLength(text, units);
        if (v === null || (min !== undefined && v < min) || (max !== undefined && v > max)) {
          e.currentTarget.setCustomValidity('Enter a valid length within the allowed bounds.');
          setError(v === null ? 'Enter a valid length, e.g. 1.25 m or 4\' 1/2".' : `Length must be ${min === undefined ? '' : `at least ${lengthInput(min, units)}`}${min !== undefined && max !== undefined ? ' and ' : ''}${max === undefined ? '' : `at most ${lengthInput(max, units)}`}.`);
          return;
        }
        setDraft(lengthInput(v, units));
        if (v !== value) onCommit(v);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === 'Escape') { e.currentTarget.value = initial; e.currentTarget.setCustomValidity(''); setDraft(initial); onDraft?.(value ?? null); setError(''); e.currentTarget.blur(); }
        props.onKeyDown?.(e);
      }} />
    {error && <span id={id} role="alert" className="text-xs text-destructive">{error}</span>}
  </>;
}
