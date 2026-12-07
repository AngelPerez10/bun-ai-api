import { describe, expect, test } from 'bun:test';
import { parseNDJSON, readText } from '../services/_stream';
import { bodyFrom, collect } from './helpers';

describe('parseNDJSON', () => {
  test('une líneas partidas entre trozos y procesa la última sin salto de línea', async () => {
    const body = bodyFrom(['{"a":', '1}\n{"b":2}\n{"error":"x"}']);
    expect(await collect(parseNDJSON(body))).toEqual([{ a: 1 }, { b: 2 }, { error: 'x' }]);
  });

  test('ignora líneas corruptas y vacías', async () => {
    const body = bodyFrom(['{"a":1}\n\nnot json\r\n{"b":2}\n']);
    expect(await collect(parseNDJSON(body))).toEqual([{ a: 1 }, { b: 2 }]);
  });
});

describe('readText', () => {
  test('corta si el proveedor deja de enviar datos', async () => {
    const body = bodyFrom(['uno', 'dos', 'tres'], { stallAfter: 1 });
    await expect(collect(readText(body, { idleMs: 50 }))).rejects.toThrow('no data for 50ms');
  });

  test('cancela el body si el consumidor deja de leer', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new TextEncoder().encode('x'));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const _ of readText(body)) break;
    await Bun.sleep(0);
    expect(cancelled).toBe(true);
  });
});
