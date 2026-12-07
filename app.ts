import type { Server } from 'bun';
import { config } from './config';
import { clientIdentifier, checkRateLimit, readJsonBody, requireApiKey, requireMasterKey } from './http/guards';
import { corsHeaders, errorResponse, json } from './http/respond';
import { toSSE } from './http/sse';
import { AllProvidersFailedError, openFirstStream } from './providers/fallback';
import type { ProviderRegistry } from './providers/registry';
import type { ChatMessage, ToolDefinition } from './types';
import { keyId, type ApiKeyManager } from './utils/auth';
import { errorMessage, logger } from './utils/logger';
import { metrics } from './utils/metrics';
import type { RateLimiter } from './utils/ratelimit';
import { tailscaleState } from './utils/tailscale';
import { validateChatRequest, ValidationError } from './utils/validation';

export interface AppDeps {
  registry: ProviderRegistry;
  keys: ApiKeyManager;
  limiter: RateLimiter;
  requireAuth: boolean;
  rateLimitEnabled: boolean;
  systemPrompt: string;
  /** Zona horaria para añadir la fecha de hoy a las instrucciones; vacío = no se añade. */
  timeZone?: string;
  heartbeatMs: number;
  maxRequestBodyBytes: number;
}

type Handler = (req: Request, server: Server<unknown>) => Response | Promise<Response>;

/** Fecha de hoy en la zona dada ("jueves, 4 de diciembre de 2026"); vacío si la zona no es válida. */
export function todayIn(timeZone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat('es-MX', { timeZone, dateStyle: 'full' }).format(now);
  } catch {
    return '';
  }
}

/** Antepone las instrucciones de Zontec (y la fecha de hoy) sin quitar las que mande el cliente. */
export function withSystemPrompt(
  messages: ChatMessage[],
  systemPrompt: string,
  timeZone = '',
  now = new Date(),
): ChatMessage[] {
  if (!systemPrompt.trim()) return messages;
  const today = timeZone ? todayIn(timeZone, now) : '';
  const content = today ? `${systemPrompt.trim()} Fecha de hoy: ${today}.` : systemPrompt;
  return [{ role: 'system', content }, ...messages];
}

/** Clave para "sticky": API key + primer mensaje del usuario, resumida en un hash. */
function conversationKey(apiKey: string | null, messages: ChatMessage[]): string {
  const firstUser = messages.find(m => m.role === 'user')?.content ?? '';
  return `${apiKey ? keyId(apiKey) : 'anon'}:${Bun.hash(firstUser).toString(36)}`;
}

export function createApp(deps: AppDeps) {
  const { registry, keys, limiter } = deps;

  const chat: Handler = async (req, server) => {
    const auth = requireApiKey(req, keys, deps.requireAuth);
    if (auth instanceof Response) return auth;
    const { apiKey } = auth;

    if (deps.rateLimitEnabled) {
      const limited = checkRateLimit(req, limiter, clientIdentifier(req, server, apiKey));
      if (limited) return limited;
    }

    const parsed = await readJsonBody(req, deps.maxRequestBodyBytes);
    if (parsed instanceof Response) return parsed;

    let messages: ChatMessage[];
    let tools: ToolDefinition[] | undefined;
    try {
      ({ messages, tools } = validateChatRequest(parsed.body));
    } catch (err) {
      if (err instanceof ValidationError) return errorResponse(req, err.message, 400);
      throw err;
    }

    // `tools: []` es lo mismo que no mandar herramientas.
    if (!tools?.length) tools = undefined;

    if (registry.services.length === 0) {
      return errorResponse(req, 'No AI provider is configured', 503);
    }

    const requestId = crypto.randomUUID().slice(0, 8);
    const startedAt = Date.now();
    const key = conversationKey(apiKey, messages);

    // Se aborta si el cliente se desconecta o si el stream termina sin completarse.
    const controller = new AbortController();
    req.signal.addEventListener('abort', () => controller.abort(), { once: true });

    let opened;
    try {
      opened = await openFirstStream(
        registry.order(key),
        withSystemPrompt(messages, deps.systemPrompt, deps.timeZone),
        controller.signal,
        (service, err) => {
          registry.markFailure(service);
          logger.warn('Provider failed', { requestId, service: service.id, error: errorMessage(err) });
        },
        tools,
      );
    } catch (err) {
      if (err instanceof AllProvidersFailedError) {
        // 503: el backend Django reintenta en 502/503/504. El detalle queda en el log.
        logger.error('All providers failed', { requestId, failures: err.failures });
        return errorResponse(req, 'AI service unavailable, try again later', 503, { 'Retry-After': '5' });
      }
      if (controller.signal.aborted) return new Response(null, { status: 499 });
      throw err;
    }

    const { service, stream } = opened;
    registry.markSuccess(service, key);
    logger.info('Chat stream started', {
      requestId,
      service: service.id,
      messages: messages.length,
      ...(tools ? { tools: tools.length } : {}),
    });

    // El heartbeat mantiene la conexión; sin límite de inactividad para este stream.
    server.timeout(req, 0);

    const events = toSSE(stream, {
      heartbeatMs: deps.heartbeatMs,
      signal: controller.signal,
      onEnd: (outcome, error) => {
        if (outcome !== 'completed') controller.abort();
        const durationMs = Date.now() - startedAt;
        metrics.record(service.id, durationMs, outcome);
        const meta = { requestId, service: service.id, outcome, durationMs };
        if (outcome === 'failed') logger.error('Chat stream failed', { ...meta, error: errorMessage(error) });
        else logger.info('Chat stream ended', meta);
      },
    });

    return new Response(
      // Bun cancela el generador si el cliente se desconecta.
      (async function* () {
        yield* events;
      }) as unknown as BodyInit,
      {
        headers: {
          ...corsHeaders(req),
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      },
    );
  };

  const health: Handler = req => json(req, { status: 'ok', timestamp: new Date().toISOString() });

  const status: Handler = req => {
    const denied = requireMasterKey(req, keys);
    if (denied) return denied;
    return json(req, {
      providers: registry.services.map(s => s.id),
      selectionStrategy: registry.strategy,
      tailscale: tailscaleState(),
      authEnabled: deps.requireAuth,
      rateLimitEnabled: deps.rateLimitEnabled,
      ...metrics.snapshot(),
    });
  };

  const listKeys: Handler = req => {
    const denied = requireMasterKey(req, keys);
    if (denied) return denied;
    return json(req, { success: true, keys: keys.list() });
  };

  const createKey: Handler = async req => {
    const denied = requireMasterKey(req, keys);
    if (denied) return denied;
    const parsed = await readJsonBody(req, 4096);
    if (parsed instanceof Response) return parsed;
    const name = (parsed.body as { name?: unknown })?.name;
    const apiKey = keys.create(typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : 'Unnamed Key');
    return json(req, { success: true, apiKey });
  };

  const revokeKey: Handler = async req => {
    const denied = requireMasterKey(req, keys);
    if (denied) return denied;
    const parsed = await readJsonBody(req, 4096);
    if (parsed instanceof Response) return parsed;
    const body = parsed.body as { key?: unknown; id?: unknown };
    const target = typeof body?.key === 'string' ? body.key : typeof body?.id === 'string' ? body.id : '';
    if (!target || !keys.revoke(target)) return errorResponse(req, 'Key not found', 404);
    return json(req, { success: true });
  };

  const routes: Record<string, Partial<Record<string, Handler>>> = {
    '/health': { GET: health },
    '/metrics': { GET: status },
    '/chat': { POST: chat },
    '/admin/keys': { GET: listKeys, POST: createKey, DELETE: revokeKey },
  };

  return async function fetch(req: Request, server: Server<unknown>): Promise<Response> {
    const { pathname } = new URL(req.url);

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(req) });
    }

    const route = routes[pathname];
    if (!route) return errorResponse(req, 'Not found', 404);

    const handler = route[req.method];
    if (!handler) {
      return errorResponse(req, 'Method not allowed', 405, { Allow: Object.keys(route).join(', ') });
    }

    try {
      return await handler(req, server);
    } catch (err) {
      logger.error('Unhandled error', { path: pathname, error: errorMessage(err) });
      return errorResponse(req, 'Internal server error', 500);
    }
  };
}

export function defaultDeps(registry: ProviderRegistry, keys: ApiKeyManager, limiter: RateLimiter): AppDeps {
  return {
    registry,
    keys,
    limiter,
    requireAuth: config.requireAuth,
    rateLimitEnabled: config.rateLimitEnabled,
    systemPrompt: config.systemPrompt,
    timeZone: config.timeZone,
    heartbeatMs: config.heartbeatMs,
    maxRequestBodyBytes: config.maxRequestBodyBytes,
  };
}
