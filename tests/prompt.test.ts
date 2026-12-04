import { describe, expect, test } from 'bun:test';
import { todayIn, withSystemPrompt } from '../app';
import { keepAlive } from '../services/ollama';

const user = { role: 'user' as const, content: 'hola' };
// 5 de diciembre 03:00 UTC = 4 de diciembre 21:00 en Ciudad de México.
const now = new Date('2026-12-05T03:00:00Z');

describe('withSystemPrompt', () => {
  test('añade la fecha de hoy en la zona configurada', () => {
    const [system, first] = withSystemPrompt([user], 'Eres Zontec.', 'America/Mexico_City', now);
    expect(system).toEqual({ role: 'system', content: 'Eres Zontec. Fecha de hoy: viernes, 4 de diciembre de 2026.' });
    expect(first).toEqual(user);
  });

  test('sin zona horaria no añade fecha', () => {
    expect(withSystemPrompt([user], 'Eres Zontec.', '', now)[0]?.content).toBe('Eres Zontec.');
  });

  test('una zona inválida se ignora en vez de romper el chat', () => {
    expect(todayIn('No/Existe', now)).toBe('');
    expect(withSystemPrompt([user], 'Eres Zontec.', 'No/Existe', now)[0]?.content).toBe('Eres Zontec.');
  });

  test('sin instrucciones no antepone nada', () => {
    expect(withSystemPrompt([user], '  ', 'America/Mexico_City', now)).toEqual([user]);
  });
});

describe('keepAlive de Ollama', () => {
  test('los segundos van como número y las duraciones como texto', () => {
    expect(keepAlive('-1')).toBe(-1);
    expect(keepAlive('3600')).toBe(3600);
    expect(keepAlive('24h')).toBe('24h');
  });
});
