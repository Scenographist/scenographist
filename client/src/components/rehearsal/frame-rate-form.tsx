import { useState } from "react";
import type { Score } from "@shared/playback/score";
import type { EditResult } from "@shared/playback/authoring";
import { changeFrameRate, FRAME_RATES, rateLabel, sameRate, type Keep } from "@shared/playback/frame-rate";
import { TICKS_PER_SECOND } from "@shared/playback/ticks";

const length = (score: Score) => `${Number((score.durationTicks / TICKS_PER_SECOND).toFixed(3))} s`;
const SHOWN = 5;

/** Change the score's frame rate (#380). It says what will happen to the times before anything changes. */
export function FrameRateForm({ score, commit }: { score: Score; commit: (r: EditResult, label: string, focus?: HTMLElement | null) => boolean }) {
  const [chosen, setChosen] = useState(-1), [keep, setKeep] = useState<Keep>("times");
  const next = FRAME_RATES[chosen], change = next && changeFrameRate(score, next.rate, keep);
  return (
    <fieldset className="space-y-2 border p-2"><legend>Frame rate</legend>
      <label className="flex items-center gap-2">Frames per second
        <select className="h-11 min-w-0 rounded border bg-background px-2" value={chosen} onChange={(e) => setChosen(Number(e.target.value))}>
          <option value={-1}>{rateLabel(score.frameRate)} now</option>
          {FRAME_RATES.map((r, i) => (sameRate(r.rate, score.frameRate) ? null : <option key={r.label} value={i}>{r.label}</option>))}
        </select>
      </label>
      {change && (
        <>
          {([["times", "Keep the times"], ["frames", "Keep the frame numbers"]] as const).map(([value, label]) => (
            <label key={value} className="flex min-h-11 items-center gap-2"><input type="radio" name="keep" checked={keep === value} onChange={() => setKeep(value)} />{label}</label>
          ))}
          <div role="status" data-testid="frame-rate-effect" className="space-y-1">
            {!change.result.ok ? <p>{change.result.error}</p> : (
              <>
                <p>{keep === "times" ? `Every cue keeps its time. The score stays ${length(score)} long.`
                  : `Every cue keeps its frame number. The score goes from ${length(score)} to ${length(change.result.score)}, and fades change with it.`}</p>
                {change.between.length > 0 && (
                  <p>{change.between.length === 1 ? "1 time falls" : `${change.between.length} times fall`} between two frames and {change.between.length === 1 ? "stays" : "stay"} there:{" "}
                    {change.between.slice(0, SHOWN).map((b) => `${b.what}, after frame ${b.frame}`).join("; ")}{change.between.length > SHOWN && `; and ${change.between.length - SHOWN} more`}.</p>
                )}
                {change.rounded > 0 && <p>{change.rounded === 1 ? "1 time was" : `${change.rounded} times were`} rounded by less than a millionth of a second.</p>}
              </>
            )}
          </div>
          <button type="button" className="min-h-11 rounded border px-3" onClick={(e) => commit(change.result, "frame rate", e.currentTarget)}>Change to {next.label}</button>
        </>
      )}
    </fieldset>
  );
}
