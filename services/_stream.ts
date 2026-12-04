import { config } from '../config';
import { ProviderError } from '../types';

interface ReadOptions {
  /** Corta si no llega ningún byte en este tiempo (proveedor colgado a mitad de respuesta). */
  idleMs?: number;
}

/**
 * Lee un body como texto. Siempre libera la conexión: si el consumidor deja de leer
 * (cliente desconectado), al salir del generador se cancela el body y el proveedor deja de generar.
 */
export async function* readText(body: ReadableStream<Uint8Array>, { idleMs = config.upstreamIdleTimeoutMs }: ReadOptions = {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProviderError(`no data for ${idleMs}ms`)), idleMs);
      });
      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = await Promise.race([reader.read(), idle]);
      } finally {
        clearTimeout(timer);
      }
      if (result.done) break;
      yield decoder.decode(result.value, { stream: true });
    }
    const rest = decoder.decode();
    if (rest) yield rest;
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Separa en líneas; la última línea se emite aunque no termine en salto de línea. */
async function* lines(chunks: AsyncIterable<string>, separator: RegExp) {
  let buffer = '';
  for await (const chunk of chunks) {
    buffer += chunk;
    const parts = buffer.split(separator);
    buffer = parts.pop() ?? '';
    yield* parts;
  }
  if (buffer.trim()) yield buffer;
}

/** NDJSON (Ollama): un objeto JSON por línea. */
export async function* parseNDJSON(body: ReadableStream<Uint8Array>, options?: ReadOptions): AsyncGenerator<any> {
  for await (const raw of lines(readText(body, options), /\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      yield JSON.parse(line);
    } catch {
      // línea corrupta: se ignora
    }
  }
}

/** SSE estilo OpenAI: devuelve el JSON de cada `data:`; termina en `[DONE]`. */
export async function* parseSSE(body: ReadableStream<Uint8Array>, options?: ReadOptions): AsyncGenerator<any> {
  for await (const raw of lines(readText(body, options), /\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data) continue;
    if (data === '[DONE]') return;
    try {
      yield JSON.parse(data);
    } catch {
      // evento no JSON: se ignora
    }
  }
}

/** 429 y 5xx merecen reintento; 4xx no (clave mala, petición inválida). */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export async function failFromResponse(provider: string, response: Response): Promise<never> {
  const text = (await response.text().catch(() => '')).slice(0, 500);
  throw new ProviderError(
    `${provider} request failed: ${response.status} ${response.statusText} - ${text}`,
    isRetryableStatus(response.status),
    response.status,
  );
}

/**
 * fetch con tiempo máximo hasta recibir las cabeceras. El signal del cliente se respeta durante
 * toda la respuesta (también mientras se lee el body).
 */
export async function fetchWithTimeout(
  provider: string,
  url: string,
  init: RequestInit & { proxy?: string },
  { signal, timeoutMs }: { signal: AbortSignal; timeoutMs: number },
): Promise<Response> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: AbortSignal.any([signal, timeout.signal]) });
  } catch (err) {
    if (signal.aborted) throw err; // el cliente se fue: no es un fallo del proveedor
    const reason = timeout.signal.aborted ? `no response after ${timeoutMs}ms` : err instanceof Error ? err.message : String(err);
    throw new ProviderError(`${provider} request failed: ${reason}`, false);
  } finally {
    clearTimeout(timer);
  }
}
