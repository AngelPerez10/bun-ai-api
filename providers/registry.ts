import type { SelectionStrategy } from '../config';
import type { AIService } from '../types';

interface RegistryOptions {
  strategy: SelectionStrategy;
  stickyTtlMs: number;
  cooldownMs: number;
}

/**
 * Decide en qué orden probar los proveedores de cada petición.
 * - priority: siempre en el orden configurado (Ollama primero).
 * - round_robin: rota el punto de partida en cada respuesta correcta.
 * - sticky: una conversación sigue con el proveedor que la empezó.
 * Un proveedor que acaba de fallar pasa al final durante `cooldownMs` (no se descarta).
 */
export class ProviderRegistry {
  readonly services: AIService[];
  private rrIndex = 0;
  private readonly sticky = new Map<string, { id: string; expiresAt: number }>();
  private readonly cooldownUntil = new Map<string, number>();

  constructor(services: AIService[], private readonly options: RegistryOptions) {
    this.services = services.filter(s => s.isEnabled());
    setInterval(() => this.sweep(), 60000).unref();
  }

  get strategy(): SelectionStrategy {
    return this.options.strategy;
  }

  order(conversationKey: string, now = Date.now()): AIService[] {
    const n = this.services.length;
    if (n === 0) return [];

    let start = 0;
    if (this.options.strategy === 'round_robin') {
      start = this.rrIndex % n;
    } else if (this.options.strategy === 'sticky') {
      const entry = this.sticky.get(conversationKey);
      const idx = entry && entry.expiresAt > now ? this.services.findIndex(s => s.id === entry.id) : -1;
      start = idx >= 0 ? idx : this.rrIndex % n;
    }

    const rotated = [...this.services.slice(start), ...this.services.slice(0, start)];
    const healthy = rotated.filter(s => (this.cooldownUntil.get(s.id) ?? 0) <= now);
    const cooling = rotated.filter(s => (this.cooldownUntil.get(s.id) ?? 0) > now);
    return [...healthy, ...cooling];
  }

  markSuccess(service: AIService, conversationKey: string, now = Date.now()) {
    this.cooldownUntil.delete(service.id);
    const idx = this.services.indexOf(service);
    if (this.options.strategy !== 'priority') this.rrIndex = idx + 1;
    if (this.options.strategy === 'sticky') {
      this.sticky.set(conversationKey, { id: service.id, expiresAt: now + this.options.stickyTtlMs });
    }
  }

  markFailure(service: AIService, now = Date.now()) {
    this.cooldownUntil.set(service.id, now + this.options.cooldownMs);
  }

  private sweep(now = Date.now()) {
    for (const [key, entry] of this.sticky) {
      if (entry.expiresAt <= now) this.sticky.delete(key);
    }
  }
}
