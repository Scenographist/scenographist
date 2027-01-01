import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { BRIEF_EXAMPLE, pieceFromBrief, type BriefPiece } from '@shared/native/brief';

/** A starter piece written as one sentence. It makes the same recipe as the buttons beside it. */
export function NativeBrief({ disabled, onAdd }: { disabled: boolean; onAdd: (piece: BriefPiece) => void }) {
  const id = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    try {
      onAdd(pieceFromBrief(text));
      setText('');
      setError('');
    } catch (reason) {
      setError((reason as Error).message);
    }
  }
  return <form className="grid gap-2 text-sm" onSubmit={submit}>
    <label htmlFor={id}>Or write one piece with its sizes</label>
    <div className="flex flex-wrap gap-2">
      <input id={id} className="min-w-0 flex-1 rounded border bg-background p-2" value={text} maxLength={300} disabled={disabled}
        aria-invalid={!!error} aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        onChange={event => { setText(event.target.value); setError(''); }} />
      <Button type="submit" size="sm" variant="outline" disabled={disabled}>Add written piece</Button>
    </div>
    <p id={`${id}-help`} className="text-xs text-muted-foreground">Example: {BRIEF_EXAMPLE}</p>
    {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
  </form>;
}
