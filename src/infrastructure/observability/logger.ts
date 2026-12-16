import { redact } from '@/lib/redact';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogContext = Record<string, unknown>;

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const RESERVED = new Set(['ts', 'level', 'msg']);

export interface Logger {
  debug(msg: string, context?: LogContext): void;
  info(msg: string, context?: LogContext): void;
  warn(msg: string, context?: LogContext): void;
  error(msg: string, context?: LogContext): void;
  child(context: LogContext): Logger;
}

export interface LoggerOptions {
  level: LogLevel;
  write: (stream: 'out' | 'err', line: string) => void;
  now?: () => Date;
}

/** Logger JSON (uma linha por evento) com mascaramento automático de dados sensíveis. */
export function createLogger(options: LoggerOptions, bound: LogContext = {}): Logger {
  const now = options.now ?? (() => new Date());

  const emit = (level: LogLevel, msg: string, context?: LogContext) => {
    if (ORDER[level] < ORDER[options.level]) return;
    const merged: LogContext = {};
    for (const [k, v] of Object.entries({ ...bound, ...context })) {
      if (!RESERVED.has(k)) merged[k] = v;
    }
    const payload = {
      ts: now().toISOString(),
      level,
      msg,
      ...(redact(merged) as LogContext),
    };
    let line: string;
    try {
      line = JSON.stringify(payload);
    } catch {
      line = JSON.stringify({ ts: payload.ts, level, msg, logError: 'unserializable-context' });
    }
    options.write(level === 'warn' || level === 'error' ? 'err' : 'out', line);
  };

  return {
    debug: (msg, ctx) => emit('debug', msg, ctx),
    info: (msg, ctx) => emit('info', msg, ctx),
    warn: (msg, ctx) => emit('warn', msg, ctx),
    error: (msg, ctx) => emit('error', msg, ctx),
    child: (ctx) => createLogger(options, { ...bound, ...ctx }),
  };
}

function envLevel(): LogLevel {
  const raw = process.env.LOG_LEVEL;
  return raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error' ? raw : 'info';
}

export const logger: Logger = createLogger({
  level: envLevel(),
  write: (stream, line) => {
    (stream === 'err' ? process.stderr : process.stdout).write(`${line}\n`);
  },
});
