import type { Server } from 'bun';
import { keyId, extractApiKey, type ApiKeyManager } from '../utils/auth';
import type { RateLimiter } from '../utils/ratelimit';
import { errorResponse } from './respond';

/** Devuelve la API key válida (o null si la auth está desactivada) o la respuesta de error. */
export function requireApiKey(req: Request, keys: ApiKeyManager, requireAuth: boolean): { apiKey: string | null } | Response {
  if (!requireAuth) return { apiKey: null };

  const apiKey = extractApiKey(req);
  if (!apiKey) {
    return errorResponse(req, 'API key required. Use Authorization: Bearer YOUR_KEY or X-API-Key header', 401);
  }
  if (!keys.validate(apiKey)) {
    return errorResponse(req, 'Invalid or disabled API key', 403);
  }
  return { apiKey };
}

export function requireMasterKey(req: Request, keys: ApiKeyManager): Response | null {
  return keys.isMaster(extractApiKey(req)) ? null : errorResponse(req, 'Master API key required', 401);
}

/**
 * Identificador para el rate limit: la API key (por su id) o, sin auth, la IP del cliente.
 * Detrás del proxy de Render se usa la última IP de X-Forwarded-For (la añade el proxy;
 * las anteriores las puede inventar el cliente).
 */
export function clientIdentifier(req: Request, server: Server<unknown>, apiKey: string | null): string {
  if (apiKey) return `key:${keyId(apiKey)}`;
  const forwarded = req.headers.get('x-forwarded-for')?.split(',').map(s => s.trim()).filter(Boolean);
  return `ip:${forwarded?.at(-1) ?? server.requestIP(req)?.address ?? 'unknown'}`;
}

export function checkRateLimit(req: Request, limiter: RateLimiter, identifier: string): Response | null {
  const result = limiter.check(identifier);
  if (result.allowed) return null;
  const resetAt = new Date(result.resetAt).toISOString();
  return errorResponse(req, 'Rate limit exceeded', 429, {
    'Retry-After': String(Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000))),
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': '0',
    'X-RateLimit-Reset': resetAt,
  });
}

/** Lee el body como JSON respetando un tamaño máximo. */
export async function readJsonBody(req: Request, maxBytes: number): Promise<{ body: unknown } | Response> {
  const length = Number(req.headers.get('content-length') ?? 0);
  if (length > maxBytes) return errorResponse(req, 'Request body too large', 413);

  const raw = await req.text();
  if (raw.length > maxBytes) return errorResponse(req, 'Request body too large', 413);
  if (!raw) return errorResponse(req, 'Request body is required', 400);
  try {
    return { body: JSON.parse(raw) };
  } catch {
    return errorResponse(req, 'Invalid JSON body', 400);
  }
}
