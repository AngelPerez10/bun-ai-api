# 🤖 Zontec AI API

API de chat con streaming (SSE) para la IA de Zontec. Responde **solo con Ollama en el servidor de Zontec** (qwen3.5:9b, GPU propia, alcanzado por Tailscale): los mensajes nunca salen a proveedores en la nube. Construida con Bun y TypeScript, sin dependencias de runtime.

```
Frontend Zontec → Backend Django (/api/ai/chat/) → esta API (Render)
                                                     │ Tailscale (userspace)
                                                     ▼
                                          Ollama en el servidor (qwen3.5:9b)
```

## Características

- **Solo IA propia**: si el servidor no responde, `/chat` devuelve 503 con `Retry-After` y el backend Django reintenta.
- **Modelo siempre listo**: cada minuto (`OLLAMA_WARMUP_INTERVAL_MS`) revisa que el modelo siga en la GPU y, si el servidor se reinició, lo carga antes de que llegue el primer usuario.
- **Streaming robusto**: heartbeat para conexiones largas, corte si el proveedor se cuelga, y **cancelación del proveedor si el cliente se desconecta** (la GPU deja de generar).
- **Seguridad**: auth por API key activada por defecto, comparación en tiempo constante, claves criptográficas, rate limit por clave, límite de tamaño del body, CORS configurable, sin detalles internos en los errores.
- **Instrucciones de Zontec** (`AI_SYSTEM_PROMPT`) antepuestas a cada conversación.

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

#### Herramientas (`tools`)

El body puede traer `tools` (definiciones `{"type":"function","function":{"name","description","parameters"}}`). Entonces solo responden proveedores que declaran soporte (`supportsTools`; hoy Ollama); si ninguno lo tiene, `503`. `tools: []` es lo mismo que no mandarlo. Sin `tools`, la petición y la respuesta son exactamente las de arriba.

Cuando el modelo pide ejecutar herramientas llegan uno o más eventos `tool_calls` (uno por cada fragmento del modelo que trae llamadas): quien llama debe juntarlos todos hasta `[DONE]`. `arguments` se pasa tal como lo da el modelo: normalmente un objeto, pero puede ser un texto JSON. Por ejemplo:

```
data: {"tool_calls":[{"function":{"name":"buscar_syscom","arguments":{"busqueda":"cámara bala 4k"}}}]}

data: [DONE]
```

Antes puede llegar texto (`{"content"}`). Quien llama ejecuta las herramientas y vuelve a llamar a `/chat` con el historial: el mensaje `assistant` con sus `tool_calls` y un mensaje `{"role":"tool","tool_name":"…","content":"…resultado…"}` por cada llamada. El mensaje de sistema del gateway siempre va primero; los `system` del cliente se conservan después.

Códigos: `401` sin clave · `403` clave inválida · `400` petición inválida · `413` body demasiado grande · `429` rate limit (`Retry-After`) · `503` ninguna IA disponible (`Retry-After`, reintentable).

## Variables de entorno

Ver [`.env.example`](.env.example). Lo mínimo:

| Variable | Descripción |
|---|---|
| `OLLAMA_URL` | Ollama del servidor (`http://100.x.y.z:11434` por Tailscale) |
| `OLLAMA_TOOLS_TEMPERATURE` | Temperatura cuando la petición trae `tools` (por defecto `0.3`; evita que el modelo invente datos sin llamar la herramienta) |
| `TS_AUTHKEY` | Llave de Tailscale reutilizable y efímera (solo en Render) |
| `MASTER_API_KEY` | Clave de administración |
| `PUBLIC_API_KEYS` | Claves de cliente, separadas por comas (incluye la del backend Django) |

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
providers/               registro y apertura del stream del proveedor
services/                Ollama y parsers de streaming
utils/                   auth, rate limit, métricas, logger, Tailscale
tests/                   bun test
```

Despliegue: ver [DEPLOYMENT.md](DEPLOYMENT.md).
