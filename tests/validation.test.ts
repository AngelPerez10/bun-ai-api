import { describe, expect, test } from 'bun:test';
import { validateChatRequest, ValidationError } from '../utils/validation';

const tool = (over: any = {}) => ({
  type: 'function',
  function: { name: 'buscar_producto', description: 'Busca', parameters: { type: 'object', properties: {} } },
  ...over,
});
const withFn = (fn: any) => tool({ function: { name: 'buscar_producto', description: 'd', parameters: {}, ...fn } });
const user = { role: 'user' as const, content: 'hola' };
const call = { role: 'assistant', content: '', tool_calls: [{ function: { name: 'buscar_producto', arguments: { q: 'x' } } }] };
const res = { role: 'tool', tool_name: 'buscar_producto', content: '{}' };
const bad = (body: any) => expect(() => validateChatRequest(body)).toThrow(ValidationError);

describe('validateChatRequest: tools', () => {
  test('acepta tools válidas y las devuelve', () => {
    const t = tool();
    expect(validateChatRequest({ messages: [user], tools: [t] }).tools).toEqual([t]);
  });
  test('sin tools: tools indefinido y mensajes iguales', () => {
    const r = validateChatRequest({ messages: [{ ...user, images: ['x'] }] });
    expect(r.tools).toBeUndefined();
    expect(r.messages).toEqual([user]);
  });
  test('rechaza tools inválidas', () => {
    bad({ messages: [user], tools: Array.from({ length: 9 }, () => tool()) });
    bad({ messages: [user], tools: [withFn({ description: 'x'.repeat(17000) })] });
    bad({ messages: [user], tools: [withFn({ name: 'Mala-Name' })] });
    bad({ messages: [user], tools: [withFn({ name: '1abc' })] });
    bad({ messages: [user], tools: [tool({ type: 'other' })] });
    bad({ messages: [user], tools: [withFn({ parameters: 'x' })] });
    bad({ messages: [user], tools: [withFn({ parameters: [] })] });
    bad({ messages: [user], tools: 'x' });
  });
  test('acepta 8 tools', () => {
    expect(validateChatRequest({ messages: [user], tools: Array.from({ length: 8 }, () => tool()) }).tools).toHaveLength(8);
  });
});

describe('validateChatRequest: mensajes tool', () => {
  test('assistant con tool_calls y content vacío', () => {
    const r = validateChatRequest({ messages: [user, call] });
    expect(r.messages[1]!.tool_calls).toEqual(call.tool_calls as any);
    expect(r.messages[1]!.content).toBe('');
  });
  test('rechaza arguments string', () => {
    bad({ messages: [user, { ...call, tool_calls: [{ function: { name: 'a', arguments: '{}' } }] }] });
  });
  test('tool con tool_name y content', () => {
    const r = validateChatRequest({ messages: [user, call, res, res] });
    expect(r.messages[2]).toEqual(res as any);
  });
  test('rechaza tool sin tool_name', () => {
    bad({ messages: [user, call, { role: 'tool', content: '{}' }] });
  });
  test('rechaza tool que no sigue a assistant con tool_calls', () => {
    bad({ messages: [user, res] });
    bad({ messages: [user, { role: 'assistant', content: 'x' }, res] });
    bad({ messages: [user, call, user, res] });
  });
  test('límites de content y de mensajes siguen vigentes', () => {
    bad({ messages: [user, call, { ...res, content: 'x'.repeat(10001) }] });
    bad({ messages: Array.from({ length: 51 }, () => user) });
  });
});
