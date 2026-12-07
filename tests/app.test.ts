import { afterAll, describe, expect, test } from 'bun:test';
import { createApp, type AppDeps } from '../app';
import { ProviderRegistry } from '../providers/registry';
import { ApiKeyManager, generateKey, safeEqual } from '../utils/auth';
import { RateLimiter } from '../utils/ratelimit';
import { validateChatRequest, ValidationError } from '../utils/validation';
import type { AIService, ToolDefinition } from '../types';
import { fakeService } from './helpers';

const MASTER = 'sk_master_test';
const KEY = 'sk_public_test';

const servers: ReturnType<typeof Bun.serve>[] = [];
afterAll(() => servers.forEach(s => s.stop(true)));

function start(services: AIService[], overrides: Partial<AppDeps> = {}) {
  const deps: AppDeps = {
    registry: new ProviderRegistry(services, { strategy: 'priority', stickyTtlMs: 1000, cooldownMs: 1000 }),
    keys: new ApiKeyManager(MASTER, [KEY]),
    limiter: new RateLimiter(100, 60000),
    requireAuth: true,
    rateLimitEnabled: true,
    systemPrompt: 'Eres Zontec.',
    heartbeatMs: 1000,
    maxRequestBodyBytes: 2048,
    ...overrides,
  };
  const server = Bun.serve({ port: 0, fetch: createApp(deps) });
  servers.push(server);
  return { url: server.url.toString().replace(/\/$/, ''), deps };
}

const chatBody = JSON.stringify({ messages: [{ role: 'user', content: 'hola', extra: 'x'.repeat(10) }] });
const authed = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

describe('app', () => {
  test('auth: sin clave 401, clave mala 403', async () => {
    const { url } = start([fakeService('a')]);
    expect((await fetch(`${url}/chat`, { method: 'POST', body: chatBody })).status).toBe(401);
    expect((await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: { Authorization: 'Bearer nope' } })).status).toBe(403);
  });

  test('chat: stream SSE con JSON, system prompt delante y campos extra descartados', async () => {
    const a = fakeService('a', { chunks: ['Hola', '\n\n', 'Zontec'] });
    const { url } = start([a]);
    const res = await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: authed });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(await res.text()).toBe(
      'data: {"content":"Hola"}\n\ndata: {"content":"\\n\\n"}\n\ndata: {"content":"Zontec"}\n\ndata: [DONE]\n\n',
    );
    expect(a.calls[0]).toEqual([
      { role: 'system', content: 'Eres Zontec.' },
      { role: 'user', content: 'hola' },
    ]);
  });

  test('chat con tools: SSE trae tool_calls y luego [DONE]; mensajes system del cliente después del gateway', async () => {
    const call = { function: { name: 'buscar_syscom', arguments: { busqueda: 'cámara' } } };
    const a = fakeService('a', { supportsTools: true, chunks: [{ type: 'tool_calls', calls: [call] }] });
    const { url } = start([a], { maxRequestBodyBytes: 8192 });
    const tools: ToolDefinition[] = [
      { type: 'function', function: { name: 'buscar_syscom', description: 'Busca', parameters: { type: 'object' } } },
    ];
    const body = JSON.stringify({
      messages: [
        { role: 'system', content: 'Reglas de herramientas.' },
        { role: 'user', content: 'busca cámaras' },
      ],
      tools,
    });
    const res = await fetch(`${url}/chat`, { method: 'POST', body, headers: authed });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(`data: ${JSON.stringify({ tool_calls: [call] })}\n\ndata: [DONE]\n\n`);
    expect(a.calls[0]).toEqual([
      { role: 'system', content: 'Eres Zontec.' },
      { role: 'system', content: 'Reglas de herramientas.' },
      { role: 'user', content: 'busca cámaras' },
    ]);
    expect(a.optionCalls[0]?.tools).toEqual(tools);
  });

  test('chat con tools y ningún proveedor que las soporte: 503', async () => {
    const a = fakeService('a');
    const { url } = start([a], { maxRequestBodyBytes: 8192 });
    const body = JSON.stringify({
      messages: [{ role: 'user', content: 'hola' }],
      tools: [{ type: 'function', function: { name: 'x', description: 'x', parameters: {} } }],
    });
    const res = await fetch(`${url}/chat`, { method: 'POST', body, headers: authed });
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(a.calls).toHaveLength(0);
  });

  test('chat con tools vacío: igual que sin tools (sin opciones de herramientas)', async () => {
    const a = fakeService('a');
    const { url } = start([a]);
    const body = JSON.stringify({ messages: [{ role: 'user', content: 'hola' }], tools: [] });
    const res = await fetch(`${url}/chat`, { method: 'POST', body, headers: authed });
    expect(await res.text()).toBe('data: {"content":"hola desde a"}\n\ndata: [DONE]\n\n');
    expect(Object.keys(a.optionCalls[0]!)).toEqual(['signal']);
  });

  test('respaldo: si el primero falla responde el segundo', async () => {
    const { url } = start([fakeService('ollama', { fail: 'fatal' }), fakeService('otro')]);
    const res = await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: authed });
    expect(await res.text()).toContain('hola desde otro');
  });

  test('todos caídos: 503 con Retry-After y sin detalles internos', async () => {
    const { url } = start([fakeService('ollama', { fail: 'fatal' })]);
    const res = await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: authed });
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(await res.text()).not.toContain('ollama down');
  });

  test('sin proveedores configurados: 503', async () => {
    const { url } = start([]);
    expect((await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: authed })).status).toBe(503);
  });

  test('body demasiado grande: 413; JSON inválido: 400', async () => {
    const { url } = start([fakeService('a')]);
    const big = JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(5000) }] });
    expect((await fetch(`${url}/chat`, { method: 'POST', body: big, headers: authed })).status).toBe(413);
    expect((await fetch(`${url}/chat`, { method: 'POST', body: '{', headers: authed })).status).toBe(400);
  });

  test('rate limit: 429 con Retry-After', async () => {
    const { url } = start([fakeService('a')], { limiter: new RateLimiter(1, 60000) });
    await (await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: authed })).text();
    const res = await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: authed });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('/health público y mínimo; /metrics y /admin solo con master key', async () => {
    const { url } = start([fakeService('a')]);
    expect(Object.keys(await (await fetch(`${url}/health`)).json())).toEqual(['status', 'timestamp']);
    expect((await fetch(`${url}/metrics`, { headers: { Authorization: `Bearer ${KEY}` } })).status).toBe(401);
    expect((await fetch(`${url}/metrics`, { headers: { Authorization: `Bearer ${MASTER}` } })).status).toBe(200);
    // La master key se comprueba antes de leer el body.
    expect((await fetch(`${url}/admin/keys`, { method: 'POST', body: '{', headers: { Authorization: 'Bearer x' } })).status).toBe(401);
  });

  test('admin: crear y revocar claves', async () => {
    const { url } = start([fakeService('a')]);
    const master = { Authorization: `Bearer ${MASTER}`, 'Content-Type': 'application/json' };
    const { apiKey } = await (await fetch(`${url}/admin/keys`, { method: 'POST', body: '{"name":"web"}', headers: master })).json();
    expect(apiKey).toStartWith('sk_');
    const ok = await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: { Authorization: `Bearer ${apiKey}` } });
    expect(ok.status).toBe(200);
    await ok.text();
    expect((await fetch(`${url}/admin/keys`, { method: 'DELETE', body: JSON.stringify({ key: apiKey }), headers: master })).status).toBe(200);
    expect((await fetch(`${url}/chat`, { method: 'POST', body: chatBody, headers: { Authorization: `Bearer ${apiKey}` } })).status).toBe(403);
  });

  test('ruta desconocida 404, método no permitido 405', async () => {
    const { url } = start([fakeService('a')]);
    expect((await fetch(`${url}/nope`)).status).toBe(404);
    const res = await fetch(`${url}/chat`);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });
});

describe('validación y claves', () => {
  test('rechaza roles y contenidos inválidos', () => {
    for (const body of [null, {}, { messages: [] }, { messages: [{ role: 'tool', content: 'x' }] }, { messages: [{ role: 'user', content: 1 }] }]) {
      expect(() => validateChatRequest(body)).toThrow(ValidationError);
    }
  });

  test('claves aleatorias y comparación segura', () => {
    expect(generateKey()).not.toBe(generateKey());
    expect(generateKey().length).toBeGreaterThan(30);
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
