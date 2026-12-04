import { describe, expect, test } from 'bun:test';
import { AllProvidersFailedError, openFirstStream } from '../providers/fallback';
import { ProviderRegistry } from '../providers/registry';
import { collect, fakeService } from './helpers';

const msgs = [{ role: 'user' as const, content: 'hola' }];
const signal = () => new AbortController().signal;

describe('openFirstStream', () => {
  test('usa el primero que responde', async () => {
    const a = fakeService('a', { fail: 'fatal' });
    const b = fakeService('b');
    const { service, stream } = await openFirstStream([a, b], msgs, signal());
    expect(service.id).toBe('b');
    expect(await collect(stream)).toEqual(['hola desde b']);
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
