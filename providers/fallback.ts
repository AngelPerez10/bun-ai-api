import { ProviderError, type AIService, type ChatMessage, type ChatOptions, type StreamEvent, type ToolDefinition } from '../types';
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
  stream: AsyncIterable<StreamEvent>;
}

/**
 * Abre el stream del primer proveedor que responda, en el orden dado. Reintenta el mismo
 * proveedor solo ante errores reintentables y si declara `retry`. Si el cliente se va, se detiene.
 * El respaldo solo es posible antes del primer trozo: una vez empezada la respuesta, no se cambia.
 * Con `tools` (no vacío) solo se prueban los proveedores con `supportsTools`; si no hay ninguno,
 * es `AllProvidersFailedError` sin llamar a nadie. `tools: []` equivale a no mandar herramientas.
 */
export async function openFirstStream(
  candidates: AIService[],
  messages: ChatMessage[],
  signal: AbortSignal,
  onFailure?: (service: AIService, error: unknown) => void,
  tools?: ToolDefinition[],
): Promise<OpenResult> {
  const failures: ProviderFailure[] = [];
  const withTools = !!tools?.length;
  // Sin herramientas, las opciones son las de siempre: solo el signal.
  const options: ChatOptions = withTools ? { signal, tools } : { signal };

  for (const service of candidates) {
    if (withTools && service.supportsTools !== true) {
      // No es una caída: no se avisa a onFailure (el proveedor no entra en enfriamiento).
      failures.push({ service: service.name, error: 'tools not supported' });
      continue;
    }

    const retries = service.retry?.retries ?? 0;

    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        const stream = await service.chat(messages, options);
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
