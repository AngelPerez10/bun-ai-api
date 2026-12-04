import { ProviderError, type AIService, type ChatMessage } from '../types';
import { errorMessage } from '../utils/logger';

export interface ProviderFailure {
  service: string;
  error: string;
}

export class AllProvidersFailedError extends Error {
  constructor(readonly failures: ProviderFailure[]) {
    super(`All providers failed: ${failures.map(f => `${f.service}: ${f.error}`).join(' | ')}`);
    this.name = 'AllProvidersFailedError';
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }
    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

interface OpenResult {
  service: AIService;
  stream: AsyncIterable<string>;
}

/**
 * Abre el stream del primer proveedor que responda, en el orden dado. Reintenta el mismo
 * proveedor solo ante errores reintentables y si declara `retry`. Si el cliente se va, se detiene.
 * El respaldo solo es posible antes del primer trozo: una vez empezada la respuesta, no se cambia.
 */
export async function openFirstStream(
  candidates: AIService[],
  messages: ChatMessage[],
  signal: AbortSignal,
  onFailure?: (service: AIService, error: unknown) => void,
): Promise<OpenResult> {
  const failures: ProviderFailure[] = [];

  for (const service of candidates) {
    const retries = service.retry?.retries ?? 0;

    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        const stream = await service.chat(messages, { signal });
        return { service, stream };
      } catch (err) {
        if (signal.aborted) throw err;
        const retryable = err instanceof ProviderError && err.retryable;
        if (retryable && attempt < retries) {
          await abortableSleep((service.retry?.backoffMs ?? 1000) * 2 ** attempt, signal);
          continue;
        }
        failures.push({ service: service.name, error: errorMessage(err) });
        onFailure?.(service, err);
        break;
      }
    }
  }

  throw new AllProvidersFailedError(failures);
}
