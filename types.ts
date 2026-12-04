export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface ChatOptions {
  /** Se aborta cuando el cliente se desconecta: el proveedor debe cancelar su petición. */
  signal: AbortSignal;
}

export interface AIService {
  /** Identificador estable (logs, métricas, configuración). */
  id: string;
  /** Nombre legible para logs. */
  name: string;
  /** true si su configuración (URL o API key) está presente. */
  isEnabled(): boolean;
  /** Reintentos sobre el mismo proveedor ante errores reintentables (p. ej. 429). */
  retry?: { retries: number; backoffMs: number };
  chat(messages: ChatMessage[], options: ChatOptions): Promise<AsyncIterable<string>>;
}

/** Error de un proveedor. `retryable` indica si tiene sentido reintentar el mismo proveedor. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
