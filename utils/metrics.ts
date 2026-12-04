export type Outcome = 'completed' | 'failed' | 'aborted';

interface ServiceMetrics {
  requests: number;
  errors: number;
  aborted: number;
  totalDuration: number;
  lastUsed: string | null;
}

class MetricsCollector {
  private readonly metrics = new Map<string, ServiceMetrics>();
  private readonly startTime = Date.now();

  record(serviceId: string, durationMs: number, outcome: Outcome) {
    let m = this.metrics.get(serviceId);
    if (!m) {
      m = { requests: 0, errors: 0, aborted: 0, totalDuration: 0, lastUsed: null };
      this.metrics.set(serviceId, m);
    }
    m.requests++;
    m.totalDuration += durationMs;
    m.lastUsed = new Date().toISOString();
    if (outcome === 'failed') m.errors++;
    if (outcome === 'aborted') m.aborted++;
  }

  snapshot() {
    const services: Record<string, unknown> = {};
    for (const [id, m] of this.metrics) {
      services[id] = {
        requests: m.requests,
        errors: m.errors,
        aborted: m.aborted,
        avgDurationMs: m.requests > 0 ? Math.round(m.totalDuration / m.requests) : 0,
        lastUsed: m.lastUsed,
        successRate: m.requests > 0 ? `${(((m.requests - m.errors) / m.requests) * 100).toFixed(2)}%` : '0%',
      };
    }
    return {
      uptimeS: Math.floor((Date.now() - this.startTime) / 1000),
      totalRequests: Array.from(this.metrics.values()).reduce((sum, m) => sum + m.requests, 0),
      services,
    };
  }
}

export const metrics = new MetricsCollector();
