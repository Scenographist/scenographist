/** #556: each value that was checked for a blocked edit, and which requirement decided it. */
import { formatLength } from "@/lib/units";
import type { TriedValue } from "@shared/workspace-repairs";

const metres = (value: number) => formatLength(value, undefined, 3);

export function TriedValues({ tried }: { tried: TriedValue[] }) {
  if (!tried.length) return null;
  return (
    <details className="border p-3 text-sm">
      <summary className="min-h-11 cursor-pointer py-2 sm:min-h-0 sm:py-0">What was checked</summary>
      <ul aria-label="Values checked" className="mt-2 space-y-2">
        {tried.map((item, index) => {
          const failed = item.rules.filter((rule) => rule.status !== "satisfied"), met = item.rules.length - failed.length;
          return (
            <li key={index}>
              <p>{metres(item.value)}{index === 0 && ", as you asked"}: {item.passes ? "passes every check" : "refused"}</p>
              <ul className="list-inside list-disc text-muted-foreground">
                {failed.map((rule) => (
                  <li key={rule.ruleId}>{rule.requirement} ({rule.ruleId}): {rule.actual === null ? "can't be measured" : `needs ${metres(rule.required)}, gets ${metres(rule.actual)}`}</li>
                ))}
                {item.other.map((message) => <li key={message}>{message}</li>)}
                {met > 0 && <li>Requirements met: {met} of {item.rules.length}</li>}
              </ul>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
