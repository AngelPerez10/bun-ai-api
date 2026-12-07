import type { ChatMessage, ToolCall, ToolDefinition } from '../types';
import { config } from '../config';

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

const TOOL_NAME = /^[a-z_][a-z0-9_]{0,63}$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function validateTools(raw: unknown): ToolDefinition[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new ValidationError('tools must be an array');
  if (raw.length > config.maxTools) {
    throw new ValidationError(`tools cannot exceed ${config.maxTools} items`);
  }
  if (Buffer.byteLength(JSON.stringify(raw)) > config.maxToolsBytes) {
    throw new ValidationError(`tools cannot exceed ${config.maxToolsBytes} bytes`);
  }
  return raw.map((t: any, i: number): ToolDefinition => {
    if (!isObject(t) || t.type !== 'function') {
      throw new ValidationError(`tools[${i}].type must be 'function'`);
    }
    const fn = t.function;
    if (!isObject(fn)) throw new ValidationError(`tools[${i}].function must be an object`);
    if (typeof fn.name !== 'string' || !TOOL_NAME.test(fn.name)) {
      throw new ValidationError(`tools[${i}].function.name is invalid`);
    }
    if (typeof fn.description !== 'string') {
      throw new ValidationError(`tools[${i}].function.description must be a string`);
    }
    if (!isObject(fn.parameters)) {
      throw new ValidationError(`tools[${i}].function.parameters must be an object`);
    }
    return {
      type: 'function',
      function: { name: fn.name, description: fn.description, parameters: fn.parameters },
    };
  });
}

function validateToolCalls(raw: unknown, i: number): ToolCall[] {
  if (!Array.isArray(raw)) throw new ValidationError(`messages[${i}].tool_calls must be an array`);
  return raw.map((c: any, j: number): ToolCall => {
    const fn = isObject(c) ? c.function : undefined;
    if (!isObject(fn) || typeof fn.name !== 'string' || !fn.name) {
      throw new ValidationError(`messages[${i}].tool_calls[${j}].function.name must be a string`);
    }
    if (!isObject(fn.arguments)) {
      throw new ValidationError(`messages[${i}].tool_calls[${j}].function.arguments must be an object`);
    }
    return { function: { name: fn.name, arguments: fn.arguments } };
  });
}

export function validateChatRequest(body: any): { messages: ChatMessage[]; tools?: ToolDefinition[] } {
  if (!body || typeof body !== 'object') {
    throw new ValidationError('Request body must be a valid JSON object');
  }

  if (!Array.isArray(body.messages)) {
    throw new ValidationError('messages must be an array');
  }

  if (body.messages.length === 0) {
    throw new ValidationError('messages array cannot be empty');
  }

  if (body.messages.length > config.maxMessagesPerRequest) {
    throw new ValidationError(`messages array cannot exceed ${config.maxMessagesPerRequest} items`);
  }

  for (let i = 0; i < body.messages.length; i++) {
    const msg = body.messages[i];

    if (!msg || typeof msg !== 'object') {
      throw new ValidationError(`messages[${i}] must be an object`);
    }

    if (!msg.role || !['user', 'assistant', 'system', 'tool'].includes(msg.role)) {
      throw new ValidationError(`messages[${i}].role must be 'user', 'assistant', 'system', or 'tool'`);
    }

    if (typeof msg.content !== 'string') {
      throw new ValidationError(`messages[${i}].content must be a string`);
    }

    if (msg.content.length > config.maxMessageLength) {
      throw new ValidationError(`messages[${i}].content exceeds maximum length of ${config.maxMessageLength}`);
    }
  }

  const tools = validateTools(body.tools);

  // Solo role, content, tool_calls y tool_name llegan a los proveedores: el resto (images…) se descarta.
  const messages: ChatMessage[] = [];
  // true mientras el último mensaje sea un assistant con tool_calls o un tool que lo continúa.
  let toolsOpen = false;
  for (let i = 0; i < body.messages.length; i++) {
    const m = body.messages[i];
    const out: ChatMessage = { role: m.role, content: m.content };
    if (m.role === 'assistant' && m.tool_calls !== undefined) {
      out.tool_calls = validateToolCalls(m.tool_calls, i);
      toolsOpen = out.tool_calls.length > 0;
    } else if (m.role === 'tool') {
      if (typeof m.tool_name !== 'string' || !m.tool_name) {
        throw new ValidationError(`messages[${i}].tool_name must be a non-empty string`);
      }
      if (!toolsOpen) {
        throw new ValidationError(`messages[${i}] (tool) must follow an assistant message with tool_calls`);
      }
      out.tool_name = m.tool_name;
    } else {
      toolsOpen = false;
    }
    messages.push(out);
  }

  return { messages, tools };
}
