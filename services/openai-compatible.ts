import type { AIService, ChatMessage, ChatOptions } from '../types';
import { failFromResponse, fetchWithTimeout, parseSSE } from './_stream';

interface OpenAICompatibleOptions {
  id: string;
  name: string;
  url: string;
  apiKey: () => string;
  model: () => string;
  /** Parámetros extra del cuerpo (temperature, max tokens…). */
  extraBody?: Record<string, unknown>;
  connectTimeoutMs?: number;
  retry?: AIService['retry'];
}

/** Proveedor con API de chat compatible con OpenAI y respuesta en SSE. */
export function openAICompatible(options: OpenAICompatibleOptions): AIService {
  const { id, name, url, apiKey, model, extraBody = {}, connectTimeoutMs = 30000, retry } = options;

  return {
    id,
    name,
    retry,
    isEnabled: () => !!apiKey(),
    async chat(messages: ChatMessage[], { signal }: ChatOptions) {
      const response = await fetchWithTimeout(
        name,
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey()}`,
          },
          body: JSON.stringify({ ...extraBody, model: model(), messages, stream: true }),
        },
        { signal, timeoutMs: connectTimeoutMs },
      );

      if (!response.ok) await failFromResponse(name, response);
      if (!response.body) throw new Error(`${name} response has no body`);
      const body = response.body;

      return (async function* () {
        for await (const event of parseSSE(body)) {
          const delta: unknown = event?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) yield delta;
        }
      })();
    },
  };
}
