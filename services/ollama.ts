import { config } from '../config';
import { ProviderError, type AIService, type ChatMessage, type ChatOptions } from '../types';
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
