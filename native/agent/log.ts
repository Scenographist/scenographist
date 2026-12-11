/** Structured agent log. Secrets never reach a line: by key name and by value. */
export type LogLevel = 'info' | 'warn' | 'error';
export interface Logger { (level: LogLevel, message: string, fields?: Record<string, unknown>): void }

const SECRET_KEYS = /^(credential|authorization|code|token|secret|password|cookie)$/i;

export function redact(value: unknown, secrets: readonly string[]): unknown {
  const live = secrets.filter(s => s.length >= 4);
  const scrub = (text: string) => live.reduce((t, s) => t.split(s).join('[redacted]'), text);
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return scrub(v);
    if (depth > 6 || v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(x => walk(x, depth + 1));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEYS.test(k) ? '[redacted]' : walk(x, depth + 1)]));
  };
  return walk(value, 0);
}

export function createLogger(write: (line: string) => void, secrets: () => readonly string[]): Logger {
  return (level, message, fields = {}) => write(JSON.stringify(redact({ time: new Date().toISOString(), level, message, ...fields }, secrets())));
}
