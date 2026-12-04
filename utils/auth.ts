import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config';
import { logger } from './logger';

interface ApiKey {
  id: string;
  name: string;
  createdAt: string;
  lastUsed: string | null;
  requestCount: number;
  enabled: boolean;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Comparación en tiempo constante (se comparan digests para igualar longitudes). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/** Identificador corto y no reversible de una clave, apto para logs. */
export function keyId(key: string): string {
  return sha256(key).toString('hex').slice(0, 12);
}

export function generateKey(prefix = 'sk_'): string {
  return prefix + randomBytes(24).toString('base64url');
}

/**
 * Claves de API en memoria: las de PUBLIC_API_KEYS se cargan al arrancar; las creadas por
 * /admin/keys se pierden al reiniciar (Render reinicia en cada despliegue y, en el plan free,
 * tras dormirse). Para una clave permanente, añádela a PUBLIC_API_KEYS.
 */
export class ApiKeyManager {
  private readonly keys = new Map<string, ApiKey>();
  private readonly masterKey: string | null;

  constructor(masterKey: string, publicKeys: readonly string[]) {
    this.masterKey = masterKey || null;
    publicKeys.forEach((key, index) => this.add(key, `Public Key ${index + 1}`));
  }

  private add(key: string, name: string) {
    this.keys.set(key, {
      id: keyId(key),
      name,
      createdAt: new Date().toISOString(),
      lastUsed: null,
      requestCount: 0,
      enabled: true,
    });
  }

  get size(): number {
    return this.keys.size;
  }

  isMaster(key: string | null): boolean {
    return !!key && !!this.masterKey && safeEqual(key, this.masterKey);
  }

  validate(key: string): boolean {
    const data = this.keys.get(key);
    if (!data?.enabled) return false;
    data.lastUsed = new Date().toISOString();
    data.requestCount++;
    return true;
  }

  create(name: string): string {
    const key = generateKey();
    this.add(key, name);
    logger.info('API key created', { name, keyId: keyId(key) });
    return key;
  }

  list() {
    return Array.from(this.keys.values()).map(k => ({ ...k }));
  }

  /** Desactiva una clave por su valor o por su id. */
  revoke(keyOrId: string): boolean {
    for (const [key, data] of this.keys) {
      if (key === keyOrId || data.id === keyOrId) {
        data.enabled = false;
        logger.info('API key revoked', { keyId: data.id });
        return true;
      }
    }
    return false;
  }
}

export const apiKeyManager = new ApiKeyManager(config.masterApiKey, config.publicApiKeys);

export function extractApiKey(req: Request): string | null {
  const authHeader = req.headers.get('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim() || null;
  }
  return req.headers.get('X-API-Key')?.trim() || null;
}
