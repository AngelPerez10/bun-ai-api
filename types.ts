export interface ToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  /** Solo en mensajes `assistant`: herramientas que el modelo pidió ejecutar. */
  tool_calls?: ToolCall[];
  /** Solo en mensajes `tool`: nombre de la herramienta cuyo resultado trae `content`. */
  tool_name?: string;
}

export interface ChatOptions {
  /** Se aborta cuando el cliente se desconecta: el proveedor debe cancelar su petición. */
  signal: AbortSignal;
  /** Herramientas que el modelo puede pedir. Solo llega (y nunca vacío) a proveedores con `supportsTools`. */
  tools?: ToolDefinition[];
}

/** Lo que entrega un proveedor mientras responde: texto o herramientas que el modelo pide ejecutar. */
export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_calls'; calls: ToolCall[] };

export interface AIService {
  /** Identificador estable (logs, métricas, configuración). */
  id: string;
  /** Nombre legible para logs. */
  name: string;
  /** true si su configuración (URL o API key) está presente. */
  isEnabled(): boolean;
  /** Reintentos sobre el mismo proveedor ante errores reintentables (p. ej. 429). */
  retry?: { retries: number; backoffMs: number };
  /** true si acepta `tools` y puede devolver eventos `tool_calls`. Sin esto no recibe peticiones con herramientas. */
  supportsTools?: boolean;
  chat(messages: ChatMessage[], options: ChatOptions): Promise<AsyncIterable<StreamEvent>>;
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
