import { afterEach, describe, expect, test } from 'bun:test';
import { config } from '../config';
import { AllProvidersFailedError, openFirstStream } from '../providers/fallback';
import { ProviderRegistry } from '../providers/registry';
import { keepAlive, ollamaService } from '../services/ollama';
import type { ChatMessage, ToolDefinition } from '../types';
import { bodyFrom, collect, fakeService, text } from './helpers';

const msgs = [{ role: 'user' as const, content: 'hola' }];
const signal = () => new AbortController().signal;

describe('openFirstStream', () => {
  test('usa el primero que responde', async () => {
    const a = fakeService('a', { fail: 'fatal' });
    const b = fakeService('b');
    const { service, stream } = await openFirstStream([a, b], msgs, signal());
    expect(service.id).toBe('b');
    expect(await collect(stream)).toEqual([text('hola desde b')]);
  });

  test('reintenta solo errores reintentables y si el proveedor lo declara', async () => {
    const a = fakeService('a', { fail: 'retryable', failTimes: 2, retry: { retries: 3, backoffMs: 1 } });
    const { service } = await openFirstStream([a], msgs, signal());
    expect(service.id).toBe('a');
    expect(a.calls).toHaveLength(3);

    const b = fakeService('b', { fail: 'fatal', retry: { retries: 3, backoffMs: 1 } });
    await expect(openFirstStream([b], msgs, signal())).rejects.toBeInstanceOf(AllProvidersFailedError);
    expect(b.calls).toHaveLength(1);
  });

  test('si todos fallan, informa de cada uno', async () => {
    const failures: string[] = [];
    const err = await openFirstStream(
      [fakeService('a', { fail: 'fatal' }), fakeService('b', { fail: 'retryable' })],
      msgs,
      signal(),
      s => failures.push(s.id),
    ).catch(e => e);
    expect(err).toBeInstanceOf(AllProvidersFailedError);
    expect(err.failures.map((f: { service: string }) => f.service)).toEqual(['a', 'b']);
    expect(failures).toEqual(['a', 'b']);
  });

  test('no prueba más proveedores si el cliente ya se fue', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const a = fakeService('a');
    await expect(openFirstStream([a], msgs, ctrl.signal)).rejects.toBeDefined();
    expect(a.calls).toHaveLength(0);
  });
});

const tools: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'buscar_syscom',
      description: 'Busca productos en Syscom',
      parameters: { type: 'object', properties: { busqueda: { type: 'string' } }, required: ['busqueda'] },
    },
  },
];

describe('openFirstStream con herramientas', () => {
  test('solo prueba proveedores que declaran supportsTools y les pasa las herramientas', async () => {
    const sin = fakeService('sin');
    const con = fakeService('con', { supportsTools: true });
    const { service } = await openFirstStream([sin, con], msgs, signal(), undefined, tools);
    expect(service.id).toBe('con');
    expect(sin.calls).toHaveLength(0);
    expect(con.optionCalls[0]?.tools).toEqual(tools);
  });

  test('si ninguno soporta herramientas: AllProvidersFailedError sin llamar a nadie', async () => {
    const a = fakeService('a');
    const b = fakeService('b', { supportsTools: false });
    const failed: string[] = [];
    const err = await openFirstStream([a, b], msgs, signal(), s => failed.push(s.id), tools).catch(e => e);
    expect(err).toBeInstanceOf(AllProvidersFailedError);
    expect(a.calls).toHaveLength(0);
    expect(b.calls).toHaveLength(0);
    // No es una caída del proveedor: no se marca como fallo (no entra en enfriamiento).
    expect(failed).toEqual([]);
  });

  test('tools vacío equivale a no mandar herramientas', async () => {
    const a = fakeService('a');
    const { service } = await openFirstStream([a], msgs, signal(), undefined, []);
    expect(service.id).toBe('a');
    expect(a.optionCalls[0]).not.toHaveProperty('tools');
  });

  test('sin herramientas las opciones son solo el signal', async () => {
    const a = fakeService('a');
    await openFirstStream([a], msgs, signal());
    expect(Object.keys(a.optionCalls[0]!)).toEqual(['signal']);
  });
});

describe('Ollama', () => {
  const realFetch = globalThis.fetch;
  const realUrl = config.ollama.url;
  let sent: any[] = [];
  let raw: string[] = [];

  function serve(lines: string[]) {
    sent = [];
    raw = [];
    (config.ollama as { url: string }).url = 'http://ollama.test';
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      raw.push(String(init.body));
      sent.push(JSON.parse(String(init.body)));
      return new Response(bodyFrom(lines), { status: 200 });
    }) as unknown as typeof fetch;
  }

  afterEach(() => {
    globalThis.fetch = realFetch;
    (config.ollama as { url: string }).url = realUrl;
  });

  test('declara soporte de herramientas', () => {
    expect(ollamaService.supportsTools).toBe(true);
  });

  test('con tools: manda las herramientas y los mensajes de herramienta tal cual', async () => {
    serve(['{"message":{"content":"ok"},"done":true}\n']);
    const history: ChatMessage[] = [
      { role: 'user', content: 'busca cámaras' },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'buscar_syscom', arguments: { busqueda: 'cámara' } } }] },
      { role: 'tool', content: '{"productos":[]}', tool_name: 'buscar_syscom' },
    ];
    await collect(await ollamaService.chat(history, { signal: signal(), tools }));
    expect(sent[0].tools).toEqual(tools);
    expect(sent[0].messages).toEqual(history);
  });

  test('con tools: options.temperature es la de herramientas (0.3 por defecto)', async () => {
    serve(['{"message":{"content":"ok"},"done":true}\n']);
    await collect(await ollamaService.chat(msgs, { signal: signal(), tools }));
    expect(config.ollama.toolsTemperature).toBe(0.3);
    expect(sent[0].options.temperature).toBe(0.3);
  });

  test('sin tools: options no lleva temperature', async () => {
    serve(['{"message":{"content":"ok"},"done":true}\n']);
    await collect(await ollamaService.chat(msgs, { signal: signal() }));
    expect('temperature' in sent[0].options).toBe(false);
  });

  test('sin tools: el body es exactamente el de siempre', async () => {
    serve(['{"message":{"content":"ok"},"done":true}\n']);
    await collect(await ollamaService.chat(msgs, { signal: signal() }));
    await collect(await ollamaService.chat(msgs, { signal: signal(), tools: [] }));
    const expected = {
      model: config.ollama.model,
      messages: msgs,
      stream: true,
      think: config.ollama.think,
      keep_alive: keepAlive(config.ollama.keepAlive),
      options: { num_ctx: config.ollama.numCtx, num_predict: config.ollama.numPredict },
    };
    // Mismo texto, mismo orden de claves: sin `tools`.
    expect(raw[0]).toBe(JSON.stringify(expected));
    expect(raw[1]).toBe(raw[0]);
  });

  test('message.tool_calls produce un evento tool_calls; el texto sigue siendo text', async () => {
    const call = { function: { name: 'buscar_syscom', arguments: { busqueda: 'dvr 8 canales' } } };
    serve([
      '{"message":{"content":"Voy a buscar"},"done":false}\n',
      `{"message":{"content":"","tool_calls":[${JSON.stringify(call)}]},"done":false}\n`,
      '{"message":{"content":""},"done":true}\n',
    ]);
    const events = await collect(await ollamaService.chat(msgs, { signal: signal(), tools }));
    expect(events).toEqual([text('Voy a buscar'), { type: 'tool_calls', calls: [call] }]);
  });

  test('tool_calls: conserva solo name y arguments', async () => {
    serve([
      '{"message":{"content":"","tool_calls":[{"id":"x1","function":{"index":0,"name":"tipo_cambio_syscom","arguments":{}}}]},"done":true}\n',
    ]);
    const events = await collect(await ollamaService.chat(msgs, { signal: signal(), tools }));
    expect(events).toEqual([{ type: 'tool_calls', calls: [{ function: { name: 'tipo_cambio_syscom', arguments: {} } }] }]);
  });
});

describe('ProviderRegistry', () => {
  const opts = { stickyTtlMs: 1000, cooldownMs: 1000 };

  test('descarta los proveedores no configurados', () => {
    const off = { ...fakeService('off'), isEnabled: () => false };
    const reg = new ProviderRegistry([fakeService('a'), off], { strategy: 'priority', ...opts });
    expect(reg.services.map(s => s.id)).toEqual(['a']);
  });

  test('priority: siempre el mismo orden; un proveedor caído va al final hasta que se enfría', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(id => fakeService(id));
    const reg = new ProviderRegistry([a!, b!, c!], { strategy: 'priority', ...opts });
    expect(reg.order('k', 0).map(s => s.id)).toEqual(['a', 'b', 'c']);
    reg.markSuccess(b!, 'k', 0);
    expect(reg.order('k', 0).map(s => s.id)).toEqual(['a', 'b', 'c']);
    reg.markFailure(a!, 0);
    expect(reg.order('k', 500).map(s => s.id)).toEqual(['b', 'c', 'a']);
    expect(reg.order('k', 1500).map(s => s.id)).toEqual(['a', 'b', 'c']);
  });

  test('round_robin rota tras cada éxito; sticky mantiene la conversación', () => {
    const [a, b] = ['a', 'b'].map(id => fakeService(id));
    const rr = new ProviderRegistry([a!, b!], { strategy: 'round_robin', ...opts });
    rr.markSuccess(a!, 'k', 0);
    expect(rr.order('k', 0)[0]!.id).toBe('b');

    const st = new ProviderRegistry([a!, b!], { strategy: 'sticky', ...opts });
    st.markSuccess(b!, 'conv1', 0);
    expect(st.order('conv1', 10)[0]!.id).toBe('b');
    expect(st.order('conv1', 2000)[0]!.id).toBe('a'); // caducó → round robin (rrIndex tras b = a)
  });
});
