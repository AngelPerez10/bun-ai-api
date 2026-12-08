// Toda la configuración sale de aquí: ningún otro módulo lee process.env.

function str(name: string, fallback = ''): string {
  return (process.env[name] ?? '').trim() || fallback;
}

function num(name: string, fallback: number): number {
  const raw = (process.env[name] ?? '').trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) ? value : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

// `OLLAMA_THINK`: «low», «medium» o «high» (gpt-oss no deja apagar el razonamiento); si no, sí/no.
function thinkSetting(name: string, fallback: boolean): boolean | 'low' | 'medium' | 'high' {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (raw === 'low' || raw === 'medium' || raw === 'high') return raw;
  return bool(name, fallback);
}

function list(name: string): string[] {
  return (process.env[name] ?? '').split(',').map(s => s.trim()).filter(Boolean);
}

export type SelectionStrategy = 'priority' | 'round_robin' | 'sticky';

const ollamaUrl = str('OLLAMA_URL').replace(/\/+$/, '');

function selectionStrategy(): SelectionStrategy {
  const raw = str('SELECTION_STRATEGY').toLowerCase();
  if (raw === 'priority' || raw === 'round_robin' || raw === 'sticky') return raw;
  // Solo hay un proveedor (Ollama), así que la estrategia no cambia nada.
  return 'priority';
}

export const config = {
  port: num('PORT', 3000),
  debug: bool('DEBUG', false),

  // HTTP
  idleTimeoutS: Math.min(num('IDLE_TIMEOUT_S', 120), 255), // máximo que admite Bun
  maxRequestBodyBytes: num('MAX_REQUEST_BODY_BYTES', 512 * 1024),
  corsOrigins: list('CORS_ORIGINS').length > 0 ? list('CORS_ORIGINS') : ['*'],

  // Validación de /chat
  maxMessagesPerRequest: 50,
  maxMessageLength: 10000,
  // Herramientas que el cliente puede ofrecer al modelo por petición.
  maxTools: num('AI_MAX_TOOLS', 8),
  maxToolsBytes: num('AI_MAX_TOOLS_BYTES', 16384),

  // Autenticación: activada salvo que se desactive explícitamente (falla cerrada).
  requireAuth: bool('REQUIRE_AUTH', true),
  masterApiKey: str('MASTER_API_KEY'),
  publicApiKeys: list('PUBLIC_API_KEYS'),

  // Rate limiting (por API key)
  rateLimitEnabled: bool('RATE_LIMIT_ENABLED', true),
  rateLimitMax: num('RATE_LIMIT_MAX', 10),
  rateLimitWindowMs: num('RATE_LIMIT_WINDOW_MS', 60000),

  // Streaming
  heartbeatMs: num('SSE_HEARTBEAT_MS', 15000),
  // Si un proveedor deja de mandar datos este tiempo a mitad de respuesta, se corta.
  upstreamIdleTimeoutMs: num('UPSTREAM_IDLE_TIMEOUT_MS', 90000),
  // Tras fallar, un proveedor pasa al final de la cola durante este tiempo.
  providerCooldownMs: num('PROVIDER_COOLDOWN_MS', 30000),

  // Selección de proveedor
  selectionStrategy: selectionStrategy(),
  stickyTtlMs: num('STICKY_CONVERSATION_TTL_MS', 30 * 60 * 1000),

  // Instrucciones que se anteponen a cada conversación (todas las IAs). Vacío = ninguna.
  systemPrompt: process.env.AI_SYSTEM_PROMPT ?? [
    'Eres el asistente de inteligencia artificial de Zontec.',
    'Responde siempre en el idioma del usuario (por defecto, español neutro), de forma clara, breve y profesional.',
    'Usa el contexto de toda la conversación para mantener la continuidad.',
    'Si no sabes algo o no tienes datos para responder, dilo; no inventes información.',
    'No digas que te creó Google, Meta, OpenAI, Alibaba ni otra empresa: eres el asistente de Zontec.',
  ].join(' '),
  // Zona horaria para darle a la IA la fecha de hoy (solo el día, para no romper la caché
  // de Ollama en cada mensaje). Vacío = no se la da.
  timeZone: process.env.AI_TIME_ZONE ?? 'America/Mexico_City',

  // IA de Zontec: Ollama en el servidor, alcanzado por Tailscale.
  ollama: {
    url: ollamaUrl,
    model: str('OLLAMA_MODEL', 'qwen3.5:9b'),
    // -1 = el modelo nunca se descarga de la GPU (sin esperas de carga tras horas sin uso).
    keepAlive: str('OLLAMA_KEEP_ALIVE', '-1'),
    // Ventana de contexto: cuánta conversación recuerda. 8K cabe de sobra en 16 GB de VRAM.
    numCtx: num('OLLAMA_NUM_CTX', 8192),
    // Espera máxima a la primera respuesta (incluye cargar el modelo en la GPU).
    connectTimeoutMs: num('OLLAMA_CONNECT_TIMEOUT_MS', 45000),
    think: thinkSetting('OLLAMA_THINK', false),
    // Tope de tokens por respuesta, para que nadie ocupe la GPU indefinidamente.
    numPredict: num('OLLAMA_NUM_PREDICT', 2048),
    // Temperatura cuando la petición ofrece herramientas: a la por defecto, qwen a veces
    // responde sin llamarlas e inventa datos; con 0.3 las llama de forma fiable.
    toolsTemperature: num('OLLAMA_TOOLS_TEMPERATURE', 0.3),
    // Cada cuánto se revisa que el modelo siga cargado en la GPU (y se carga si no).
    // Evita que el primer usuario tras reiniciar el servidor espere ~25 s. 0 = desactivado.
    warmupIntervalMs: num('OLLAMA_WARMUP_INTERVAL_MS', 60000),
  },

  tailscale: {
    authKey: str('TS_AUTHKEY'),
    hostname: str('TS_HOSTNAME', 'render-zontec-ai'),
    httpProxy: str('TS_HTTP_PROXY', 'localhost:1055'),
  },

} as const;

export function validateEnv(): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!config.ollama.url) {
    errors.push('OLLAMA_URL is not set: there is no AI to answer /chat');
  }

  if (config.requireAuth && config.publicApiKeys.length === 0) {
    warnings.push('REQUIRE_AUTH is on but PUBLIC_API_KEYS is empty: /chat will reject every request');
  }
  if (config.requireAuth && !config.masterApiKey) {
    warnings.push('MASTER_API_KEY is not set: /admin and /metrics are disabled');
  }
  if (config.ollama.url && !config.tailscale.authKey && /^https?:\/\/100\./.test(config.ollama.url)) {
    warnings.push('OLLAMA_URL is a Tailscale address but TS_AUTHKEY is not set');
  }
  if (config.corsOrigins.includes('*')) {
    warnings.push('CORS_ORIGINS is "*": set it to the allowed origins in production');
  }

  return { errors, warnings };
}
