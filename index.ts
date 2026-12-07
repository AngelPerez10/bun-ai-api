import { createApp, defaultDeps } from './app';
import { config, validateEnv } from './config';
import { ProviderRegistry } from './providers/registry';
import { ollamaService, startOllamaWarmup } from './services/ollama';
import { apiKeyManager } from './utils/auth';
import { logger } from './utils/logger';
import { rateLimiter } from './utils/ratelimit';
import { startTailscale } from './utils/tailscale';

const { errors, warnings } = validateEnv();
errors.forEach(e => logger.error(e));
warnings.forEach(w => logger.warn(w));

// Única IA: Ollama (qwen) en el servidor de Zontec. Sin respaldo en la nube: los mensajes
// nunca salen de la red de Zontec; si el servidor no responde, /chat devuelve 503.
const registry = new ProviderRegistry(
  [ollamaService],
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

// En segundo plano: mientras Tailscale conecta, /chat responde 503 y el backend reintenta.
void startTailscale();

// Mantiene el modelo cargado en la GPU; si Tailscale aún no conecta, espera a la siguiente vuelta.
startOllamaWarmup();
