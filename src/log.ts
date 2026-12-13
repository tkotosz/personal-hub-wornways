// JSON logs to stdout with the fields the platform's collector expects: service, level,
// correlationId, traceId (personal-hub's service contract).
import { AsyncLocalStorage } from 'node:async_hooks';

type Context = { correlationId?: string; traceId?: string };
const context = new AsyncLocalStorage<Context>();

/** Runs `work` with these ids on every log line written inside it. */
export function withLogContext<T>(ids: Context, work: () => T): T {
  return context.run(ids, work);
}

/** The trace id inside a W3C traceparent (`00-<trace>-<span>-<flags>`). */
export function traceIdOf(traceparent: string | null | undefined): string | undefined {
  return traceparent?.split('-')[1];
}

function write(
  level: 'debug' | 'info' | 'warning' | 'error',
  message: string,
  fields: Record<string, unknown>,
) {
  const ids = context.getStore() ?? {};
  process.stdout.write(
    JSON.stringify({
      time: new Date().toISOString(),
      service: 'wornways',
      level,
      message,
      ...ids,
      ...fields,
    }) + '\n',
  );
}

export const log = {
  info: (message: string, fields: Record<string, unknown> = {}) => write('info', message, fields),
  warning: (message: string, fields: Record<string, unknown> = {}) => write('warning', message, fields),
  error: (message: string, fields: Record<string, unknown> = {}) => write('error', message, fields),
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
