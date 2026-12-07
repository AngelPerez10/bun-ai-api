import { ProviderError, type AIService, type ChatMessage, type ChatOptions, type StreamEvent } from '../types';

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

/** Atajo para eventos de texto en las pruebas. */
export const text = (t: string): StreamEvent => ({ type: 'text', text: t });

interface FakeOptions {
  /** Un string es un evento de texto; un objeto se emite tal cual. */
  chunks?: (string | StreamEvent)[];
  fail?: 'retryable' | 'fatal';
  failTimes?: number;
  midStreamError?: boolean;
  retry?: AIService['retry'];
  supportsTools?: boolean;
}

/** Proveedor falso que registra lo que recibe. */
export function fakeService(id: string, options: FakeOptions = {}) {
  const calls: ChatMessage[][] = [];
  const optionCalls: ChatOptions[] = [];
  let failures = 0;
  const service: AIService & { calls: ChatMessage[][]; optionCalls: ChatOptions[] } = {
    id,
    name: id,
    calls,
    optionCalls,
    retry: options.retry,
    supportsTools: options.supportsTools,
    isEnabled: () => true,
    async chat(messages, chatOptions) {
      calls.push(messages);
      optionCalls.push(chatOptions);
      if (options.fail && failures < (options.failTimes ?? Infinity)) {
        failures++;
        throw new ProviderError(`${id} down`, options.fail === 'retryable', 503);
      }
      const chunks = options.chunks ?? [`hola desde ${id}`];
      return (async function* () {
        for (const c of chunks) yield typeof c === 'string' ? text(c) : c;
        if (options.midStreamError) throw new Error('boom');
      })();
    },
  };
  return service;
}
