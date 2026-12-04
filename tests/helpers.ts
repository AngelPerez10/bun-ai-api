import { ProviderError, type AIService, type ChatMessage } from '../types';

/** Body que entrega los trozos dados (pueden partir líneas por la mitad). */
export function bodyFrom(chunks: string[], { delayMs = 0, stallAfter = -1 } = {}): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    async pull(controller) {
      if (i === stallAfter) return new Promise(() => {}); // se cuelga para siempre
      if (i >= chunks.length) return controller.close();
      if (delayMs) await Bun.sleep(delayMs);
      controller.enqueue(encoder.encode(chunks[i++]!));
    },
  });
}

export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

interface FakeOptions {
  chunks?: string[];
  fail?: 'retryable' | 'fatal';
  failTimes?: number;
  midStreamError?: boolean;
  retry?: AIService['retry'];
}

/** Proveedor falso que registra lo que recibe. */
export function fakeService(id: string, options: FakeOptions = {}) {
  const calls: ChatMessage[][] = [];
  let failures = 0;
  const service: AIService & { calls: ChatMessage[][] } = {
    id,
    name: id,
    calls,
    retry: options.retry,
    isEnabled: () => true,
    async chat(messages) {
      calls.push(messages);
      if (options.fail && failures < (options.failTimes ?? Infinity)) {
        failures++;
        throw new ProviderError(`${id} down`, options.fail === 'retryable', 503);
      }
      const chunks = options.chunks ?? [`hola desde ${id}`];
      return (async function* () {
        for (const c of chunks) yield c;
        if (options.midStreamError) throw new Error('boom');
      })();
    },
  };
  return service;
}
