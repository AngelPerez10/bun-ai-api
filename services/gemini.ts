import { config } from '../config';
import type { AIService, ChatMessage, ChatOptions } from '../types';
import { failFromResponse, fetchWithTimeout } from './_stream';

const NAME = 'Gemini';

/** Convierte el historial al formato de Gemini: system aparte, assistant → model. */
export function toGeminiRequest(messages: ChatMessage[]) {
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
  const contents = messages
    .filter(m => m.role !== 'system')
    .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));

  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
  };
}

export const geminiService: AIService = {
  id: 'gemini',
  name: NAME,
  isEnabled: () => !!config.gemini.apiKey,
  async chat(messages: ChatMessage[], { signal }: ChatOptions) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.gemini.model)}:generateContent`;
    const response = await fetchWithTimeout(
      NAME,
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.gemini.apiKey },
        body: JSON.stringify(toGeminiRequest(messages)),
      },
      { signal, timeoutMs: 60000 },
    );

    if (!response.ok) await failFromResponse(NAME, response);

    const data: any = await response.json();
    const content: string = data.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? '').join('') ?? '';

    return (async function* () {
      if (content) yield content;
    })();
  },
};
