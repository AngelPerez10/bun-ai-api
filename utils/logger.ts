import { config } from '../config';

type LogLevel = 'info' | 'warn' | 'error' | 'debug';
type Meta = Record<string, unknown>;

function write(level: LogLevel, message: string, meta?: Meta) {
  const line = JSON.stringify({ level, message, timestamp: new Date().toISOString(), ...meta });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  info: (message: string, meta?: Meta) => write('info', message, meta),
  warn: (message: string, meta?: Meta) => write('warn', message, meta),
  error: (message: string, meta?: Meta) => write('error', message, meta),
  debug: (message: string, meta?: Meta) => {
    if (config.debug) write('debug', message, meta);
  },
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
