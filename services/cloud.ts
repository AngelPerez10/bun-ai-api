import { config } from '../config';
import { openAICompatible } from './openai-compatible';

// Respaldo en la nube. Cada uno se activa solo si su API key está definida.

export const groqService = openAICompatible({
  id: 'groq',
  name: 'Groq',
  url: 'https://api.groq.com/openai/v1/chat/completions',
  apiKey: () => config.groq.apiKey,
  model: () => config.groq.model,
  extraBody: { temperature: 0.6, max_completion_tokens: 4096, top_p: 1 },
});

export const cerebrasService = openAICompatible({
  id: 'cerebras',
  name: 'Cerebras',
  url: 'https://api.cerebras.ai/v1/chat/completions',
  apiKey: () => config.cerebras.apiKey,
  model: () => config.cerebras.model,
  extraBody: { temperature: 0.2, max_completion_tokens: 2048, top_p: 1 },
});

export const openrouterService = openAICompatible({
  id: 'openrouter',
  name: 'OpenRouter',
  url: 'https://openrouter.ai/api/v1/chat/completions',
  apiKey: () => config.openrouter.apiKey,
  model: () => config.openrouter.model,
  // El modelo gratuito devuelve 429 a menudo: se reintenta con espera exponencial.
  retry: { retries: config.openrouter.retries, backoffMs: config.openrouter.backoffMs },
});

export const huggingfaceService = openAICompatible({
  id: 'huggingface',
  name: 'Hugging Face',
  url: 'https://router.huggingface.co/v1/chat/completions',
  apiKey: () => config.huggingface.token,
  model: () => config.huggingface.model,
});
