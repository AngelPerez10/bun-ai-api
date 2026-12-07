import { describe, expect, test } from 'bun:test';
import { INTERRUPTED_NOTICE, sseData, toSSE } from '../http/sse';
import type { StreamEvent } from '../types';
import type { Outcome } from '../utils/metrics';
import { collect, text } from './helpers';

function run(source: AsyncIterable<StreamEvent>, heartbeatMs = 1000) {
  const ended: { outcome?: Outcome; error?: unknown } = {};
  const events = toSSE(source, {
    heartbeatMs,
    signal: new AbortController().signal,
    onEnd: (outcome, error) => Object.assign(ended, { outcome, error }),
  });
  return { events, ended };
}

describe('toSSE', () => {
  test('envía JSON por trozo (conserva saltos de línea y números), omite vacíos y termina con [DONE]', async () => {
    const { events, ended } = run((async function* () {
      yield text('línea 1\nlínea 2\n\n');
      yield text('');
      yield text('123');
    })());
    expect(await collect(events)).toEqual([
      sseData({ content: 'línea 1\nlínea 2\n\n' }),
      sseData({ content: '123' }),
      'data: [DONE]\n\n',
    ]);
    expect(ended.outcome).toBe('completed');
  });

  test('tool_calls: un evento con las llamadas tal cual, entre texto y [DONE]', async () => {
    const calls = [{ function: { name: 'buscar_syscom', arguments: { busqueda: 'nvr\n4k', pagina: 2 } } }];
    const { events, ended } = run((async function* (): AsyncGenerator<StreamEvent> {
      yield text('Busco…');
      yield { type: 'tool_calls', calls: [] };
      yield { type: 'tool_calls', calls };
    })());
    const out = await collect(events);
    expect(out).toEqual([
      sseData({ content: 'Busco…' }),
      'data: {"tool_calls":[{"function":{"name":"buscar_syscom","arguments":{"busqueda":"nvr\\n4k","pagina":2}}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    expect(ended.outcome).toBe('completed');
  });

  test('cada evento ocupa una sola línea data:', () => {
    expect(sseData({ content: 'a\r\nb' }).split('\n').filter(Boolean)).toHaveLength(1);
  });

  test('error a mitad: aviso visible + [DONE], resultado failed', async () => {
    const { events, ended } = run((async function* () {
      yield text('parcial');
      throw new Error('boom');
    })());
    const out = await collect(events);
    expect(out).toEqual([
      sseData({ content: 'parcial' }),
      sseData({ error: 'stream_interrupted', content: INTERRUPTED_NOTICE }),
      'data: [DONE]\n\n',
    ]);
    expect(ended.outcome).toBe('failed');
  });

  test('manda heartbeat mientras el proveedor está callado', async () => {
    const { events } = run((async function* () {
      await Bun.sleep(130);
      yield text('tarde');
    })(), 50);
    const out = await collect(events);
    expect(out.filter(e => e === ': ping\n\n').length).toBeGreaterThanOrEqual(2);
    expect(out).toContain(sseData({ content: 'tarde' }));
  });

  test('si el consumidor se va, cierra el proveedor y marca aborted', async () => {
    let closed = false;
    const { events, ended } = run((async function* () {
      try {
        yield text('a');
        yield text('b');
      } finally {
        closed = true;
      }
    })());
    await events.next();
    await events.return(undefined);
    await Bun.sleep(0);
    expect(closed).toBe(true);
    expect(ended.outcome).toBe('aborted');
  });
});
