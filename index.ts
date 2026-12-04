import { createApp, defaultDeps } from './app';
import { config, validateEnv } from './config';
import { ProviderRegistry } from './providers/registry';
import { cerebrasService, groqService, huggingfaceService, openrouterService } from './services/cloud';
import { geminiService } from './services/gemini';
import { ollamaService } from './services/ollama';
import { apiKeyManager } from './utils/auth';
import { logger } from './utils/logger';
import { rateLimiter } from './utils/ratelimit';
import { startTailscale } from './utils/tailscale';

const { errors, warnings } = validateEnv();
errors.forEach(e => logger.error(e));
warnings.forEach(w => logger.warn(w));

// Orden = prioridad: Ollama (servidor de Zontec) primero; la nube es respaldo.
const registry = new ProviderRegistry(
  [ollamaService, groqService, cerebrasService, openrouterService, geminiService, huggingfaceService],
  { strategy: config.selectionStrategy, stickyTtlMs: config.stickyTtlMs, cooldownMs: config.providerCooldownMs },
);

const server = Bun.serve({
  port: config.port,
  idleTimeout: config.idleTimeoutS,
  maxRequestBodySize: config.maxRequestBodyBytes,
  fetch: createApp(defaultDeps(registry, apiKeyManager, rateLimiter)),
});

logger.info('Server started', {
  url: server.url.toString(),
  providers: registry.services.map(s => s.id),
  selectionStrategy: registry.strategy,
  authEnabled: config.requireAuth,
  apiKeys: apiKeyManager.size,
});

// En segundo plano: mientras Tailscale conecta, Ollama se salta y responde el respaldo.
void startTailscale();
