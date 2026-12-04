# 🤖 Zontec AI API

API de chat con streaming (SSE) para la IA de Zontec. Responde con **Ollama en el servidor de Zontec** (GPU propia, alcanzado por Tailscale) y usa proveedores en la nube solo como **respaldo**. Construida con Bun y TypeScript, sin dependencias de runtime.

```
Frontend Zontec → Backend Django (/api/ai/chat/) → esta API (Render)
                                                     │ Tailscale (userspace)
                                                     ▼
                                          Ollama en el servidor (qwen3.5:9b)
                                                     │ si no responde ↓
                                          Groq / Cerebras / OpenRouter / Gemini / HF
```

## Características

- **Prioridad a la IA propia** (`SELECTION_STRATEGY=priority`): siempre Ollama primero; la nube solo si falla. Un proveedor caído pasa al final de la cola durante `PROVIDER_COOLDOWN_MS`.
- **Streaming robusto**: heartbeat para conexiones largas, corte si el proveedor se cuelga, y **cancelación del proveedor si el cliente se desconecta** (la GPU deja de generar).
- **Seguridad**: auth por API key activada por defecto, comparación en tiempo constante, claves criptográficas, rate limit por clave, límite de tamaño del body, CORS configurable, sin detalles internos en los errores.
- **Instrucciones de Zontec** (`AI_SYSTEM_PROMPT`) antepuestas a cada conversación, en todos los proveedores.

## Endpoints

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| POST | `/chat` | API key | Chat en streaming (SSE) |
| GET | `/health` | — | Estado mínimo (`{status, timestamp}`) |
| GET | `/metrics` | master key | Proveedores, estrategia, estado de Tailscale y métricas |
| GET/POST/DELETE | `/admin/keys` | master key | Listar / crear / revocar claves (en memoria) |

### `POST /chat`

```bash
curl -N https://TU-SERVICIO.onrender.com/chat \
  -H "Authorization: Bearer TU_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Hola"}]}'
```

Respuesta (`text/event-stream`):

```
data: {"content":"Hola, "}

data: {"content":"¿en qué te ayudo?"}

: ping                     ← heartbeat (ignorar)

data: [DONE]
```

Si el proveedor falla a mitad de respuesta llega `data: {"error":"stream_interrupted","content":"…aviso…"}` y después `[DONE]`.

Códigos: `401` sin clave · `403` clave inválida · `400` petición inválida · `413` body demasiado grande · `429` rate limit (`Retry-After`) · `503` ninguna IA disponible (`Retry-After`, reintentable).

## Variables de entorno

Ver [`.env.example`](.env.example). Lo mínimo:

| Variable | Descripción |
|---|---|
| `OLLAMA_URL` | Ollama del servidor (`http://100.109.166.42:11434` por Tailscale) |
| `TS_AUTHKEY` | Llave de Tailscale reutilizable y efímera (solo en Render) |
| `MASTER_API_KEY` | Clave de administración |
| `PUBLIC_API_KEYS` | Claves de cliente, separadas por comas (incluye la del backend Django) |
| `GROQ_API_KEY`, `GEMINI_API_KEY`… | Opcionales: respaldo en la nube |

## Desarrollo

```bash
bun install
bun run dev         # con OLLAMA_URL=http://localhost:11434 o la IP de Tailscale
bun test            # tests
bun run typecheck
```

`TS_AUTHKEY` solo se usa en Linux (el contenedor); en local Ollama se llama directo.

## Estructura

```
index.ts                 arranque: config, registro de proveedores, Bun.serve, Tailscale
app.ts                   rutas y handlers (createApp, inyectable en tests)
config.ts                toda la configuración (único lector de process.env)
http/                    respuestas + CORS, guards (auth, rate limit, body), SSE
providers/               registro (orden y estrategia) y respaldo entre proveedores
services/                Ollama, proveedores OpenAI-compatibles, Gemini, parsers de streaming
utils/                   auth, rate limit, métricas, logger, Tailscale
tests/                   bun test
```

Despliegue: ver [DEPLOYMENT.md](DEPLOYMENT.md).
