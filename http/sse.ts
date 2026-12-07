import type { StreamEvent } from '../types';
import type { Outcome } from '../utils/metrics';

/** Texto que ve el usuario si la respuesta se corta a medias. */
export const INTERRUPTED_NOTICE = '\n\n⚠️ La respuesta se interrumpió. Intenta de nuevo.';

const HEARTBEAT = Symbol('heartbeat');

export function sseData(payload: unknown): string {
  // JSON en una sola línea: conserva saltos de línea y números dentro del texto.
  return `data: ${JSON.stringify(payload)}\n\n`;
}

interface ToSSEOptions {
  heartbeatMs: number;
  signal: AbortSignal;
  onEnd: (outcome: Outcome, error?: unknown) => void;
}

/**
 * Convierte los eventos de un proveedor en eventos SSE:
 * - cada trozo de texto: `data: {"content": "..."}`; los vacíos se omiten;
 * - herramientas pedidas: `data: {"tool_calls": [{"function": {"name", "arguments"}}]}`; sin llamadas se omite;
 * - sin datos durante `heartbeatMs`: comentario `: ping` (mantiene viva la conexión);
 * - al terminar: `data: [DONE]`;
 * - si el proveedor falla a mitad: un aviso visible y `[DONE]` (el cliente no ve un corte de red).
 * Si el cliente se desconecta, Bun cancela este generador y `finally` cierra el proveedor.
 */
export async function* toSSE(source: AsyncIterable<StreamEvent>, { heartbeatMs, signal, onEnd }: ToSSEOptions) {
  const iterator = source[Symbol.asyncIterator]();
  let outcome: Outcome = 'aborted';
  let error: unknown;
  let pending: Promise<IteratorResult<StreamEvent>> | null = null;

  try {
    while (true) {
      pending ??= iterator.next();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = new Promise<typeof HEARTBEAT>(resolve => {
        timer = setTimeout(() => resolve(HEARTBEAT), heartbeatMs);
      });
      const result = await Promise.race([pending, tick]).finally(() => clearTimeout(timer));

      if (result === HEARTBEAT) {
        yield ': ping\n\n';
        continue;
      }
      pending = null;
      if (result.done) break;
      const event = result.value;
      if (event.type === 'text') {
        if (event.text) yield sseData({ content: event.text });
      } else if (event.calls.length) {
        yield sseData({ tool_calls: event.calls });
      }
    }
    outcome = 'completed';
    yield 'data: [DONE]\n\n';
  } catch (err) {
    if (signal.aborted) {
      outcome = 'aborted';
    } else {
      outcome = 'failed';
      error = err;
      yield sseData({ error: 'stream_interrupted', content: INTERRUPTED_NOTICE });
      yield 'data: [DONE]\n\n';
    }
  } finally {
    if (outcome !== 'completed') {
      // La lectura pendiente fallará al abortar: que no quede como rechazo sin manejar.
      pending?.catch(() => {});
      // No se espera: si el proveedor está bloqueado leyendo, el abort del signal lo libera.
      iterator.return?.()?.catch(() => {});
    }
    onEnd(outcome, error);
  }
}
