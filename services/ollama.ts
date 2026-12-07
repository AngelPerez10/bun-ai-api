import { config } from '../config';
import { ProviderError, type AIService, type ChatMessage, type ChatOptions } from '../types';
import { errorMessage, logger } from '../utils/logger';
import { tailscaleProxyUrl, tailscaleRequired, tailscaleState } from '../utils/tailscale';
import { failFromResponse, fetchWithTimeout, parseNDJSON } from './_stream';

const NAME = `Ollama (${config.ollama.model})`;

/** Ollama acepta duraciones ("24h") o segundos como número (-1 = siempre cargado). */
export function keepAlive(value: string): string | number {
  return /^-?\d+$/.test(value) ? Number(value) : value;
}

/** IA de Zontec: Ollama en el servidor, alcanzado por Tailscale (OLLAMA_URL=http://100.x.y.z:11434). */
export const ollamaService: AIService = {
  id: 'ollama',
  name: NAME,
  isEnabled: () => !!config.ollama.url,
  async chat(messages: ChatMessage[], { signal }: ChatOptions) {
    // Sin túnel la IP 100.x no es alcanzable: fallar ya, en vez de esperar al timeout,
    // y nunca mandar los mensajes fuera del túnel.
    const proxy = tailscaleProxyUrl();
    if (tailscaleRequired() && !proxy) {
      throw new ProviderError(`Tailscale not connected (${tailscaleState()})`);
    }

    const response = await fetchWithTimeout(
      NAME,
      `${config.ollama.url}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: config.ollama.model,
          messages,
          stream: true,
          think: config.ollama.think,
          keep_alive: keepAlive(config.ollama.keepAlive),
          options: { num_ctx: config.ollama.numCtx, num_predict: config.ollama.numPredict },
        }),
        ...(proxy ? { proxy } : {}),
      },
      { signal, timeoutMs: config.ollama.connectTimeoutMs },
    );

    if (!response.ok) await failFromResponse(NAME, response);
    if (!response.body) throw new Error(`${NAME} response has no body`);
    const body = response.body;

    return (async function* () {
      for await (const event of parseNDJSON(body)) {
        if (event?.error) throw new ProviderError(`${NAME} stream error: ${event.error}`);
        const delta: unknown = event?.message?.content;
        if (typeof delta === 'string' && delta) yield delta;
        if (event?.done) return;
      }
    })();
  },
};

/** "qwen3.5" y "qwen3.5:latest" son el mismo modelo para Ollama. */
function withTag(model: string): string {
  return model.includes(':') ? model : `${model}:latest`;
}

/**
 * ¿Hay que cargar el modelo? Sí si no aparece en /api/ps o si está cargado con otro contexto:
 * en ese caso Ollama lo recargaría en el siguiente chat, que es justo la espera a evitar.
 */
export function needsWarmUp(ps: unknown, model: string, numCtx: number): boolean {
  const models: any[] = Array.isArray((ps as any)?.models) ? (ps as any).models : [];
  const loaded = models.find(m => withTag(String(m?.model ?? m?.name ?? '')) === withTag(model));
  if (!loaded) return true;
  return typeof loaded.context_length === 'number' && loaded.context_length !== numCtx;
}

/** Carga el modelo en la GPU si no lo está. No lanza excepciones. */
export async function warmUpOllama(): Promise<void> {
  if (!config.ollama.url) return;
  const proxy = tailscaleProxyUrl();
  if (tailscaleRequired() && !proxy) return; // sin túnel: se reintenta en la siguiente vuelta
  const via = proxy ? { proxy } : {};
  const signal = new AbortController().signal;

  try {
    const ps = await fetchWithTimeout(NAME, `${config.ollama.url}/api/ps`, { ...via }, { signal, timeoutMs: 10000 });
    if (!ps.ok) await failFromResponse(NAME, ps);
    if (!needsWarmUp(await ps.json(), config.ollama.model, config.ollama.numCtx)) return;

    const started = Date.now();
    logger.info('Loading Ollama model into the GPU', { model: config.ollama.model });
    // Sin prompt, /api/generate solo carga el modelo. Mismas opciones que los chats.
    const load = await fetchWithTimeout(
      NAME,
      `${config.ollama.url}/api/generate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: config.ollama.model,
          keep_alive: keepAlive(config.ollama.keepAlive),
          options: { num_ctx: config.ollama.numCtx },
        }),
        ...via,
      },
      { signal, timeoutMs: 180000 },
    );
    if (!load.ok) await failFromResponse(NAME, load);
    await load.text();
    logger.info('Ollama model loaded', { model: config.ollama.model, durationMs: Date.now() - started });
  } catch (err) {
    logger.warn('Ollama warm-up failed', { error: errorMessage(err) });
  }
}

/** Revisa periódicamente que el modelo siga cargado (p. ej. tras reiniciar el servidor). */
export function startOllamaWarmup(): void {
  const every = config.ollama.warmupIntervalMs;
  if (!config.ollama.url || every <= 0) return;

  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    warmUpOllama().finally(() => { running = false; });
  };
  tick();
  setInterval(tick, every).unref();
}
