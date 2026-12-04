# 🚀 Despliegue (Render + servidor de Zontec)

## 1. Servidor de Zontec (Windows, GPU)

- Ollama corre como tarea programada `Ollama-Serve` (arranca con el PC, se reinicia si cae) con `OLLAMA_HOST=0.0.0.0:11434`.
- Firewall: el puerto 11434 solo acepta conexiones desde Tailscale (`100.64.0.0/10`, interfaz Tailscale); Ollama está bloqueado en redes públicas/dominio.
- Modelo: `ollama pull qwen3.5:9b`.
- Comprobación desde un equipo de la tailnet: `curl http://100.109.166.42:11434/api/version`.

## 2. Llave de Tailscale

En https://login.tailscale.com/admin/settings/keys → **Generate auth key**: marcar **Reusable** y **Ephemeral** (el nodo de Render desaparece al apagarse). Recomendado: asignarle una etiqueta (p. ej. `tag:render`) y una regla de acceso que solo permita `tag:render → 100.109.166.42:11434`.

## 3. Servicio en Render

Docker, desde este repositorio (`render.yaml`). Variables en **Environment**:

| Variable | Valor |
|---|---|
| `TS_AUTHKEY` | la llave del paso 2 🔒 |
| `MASTER_API_KEY` | `sk_master_` + valor aleatorio largo 🔒 |
| `PUBLIC_API_KEYS` | claves de cliente separadas por comas; incluye el `AI_API_KEY` del backend Django 🔒 |
| `OLLAMA_URL` | `http://100.109.166.42:11434` |
| `CORS_ORIGINS` | orígenes permitidos (no hace falta para llamadas servidor a servidor) |
| `GROQ_API_KEY`, `GEMINI_API_KEY`… | opcionales: respaldo |

Generar una clave: `bun -e "console.log('sk_master_' + crypto.randomUUID().replaceAll('-', ''))"`.

> Plan free: el servicio se duerme tras 15 min sin uso y tarda en despertar; además las claves creadas con `/admin/keys` se pierden al reiniciar. Para producción, plan Starter y claves fijas en `PUBLIC_API_KEYS`.

## 4. Backend Django

`AI_API_URL` = URL del servicio de Render; `AI_API_KEY` = una de `PUBLIC_API_KEYS`.

## 5. Verificación

```bash
curl https://TU-SERVICIO.onrender.com/health
curl https://TU-SERVICIO.onrender.com/metrics -H "Authorization: Bearer $MASTER_API_KEY"   # tailscale: "connected"
curl -N https://TU-SERVICIO.onrender.com/chat -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" -d '{"messages":[{"role":"user","content":"Hola"}]}'
```

## Problemas frecuentes

| Síntoma | Causa probable |
|---|---|
| `/metrics` → `tailscale: "failed"` | `TS_AUTHKEY` caducada o no reutilizable; ver logs `tailscale up failed` |
| 503 en `/chat` | Servidor apagado / Ollama caído y sin respaldo configurado |
| 403 | La clave del backend no está en `PUBLIC_API_KEYS` |
| Respuestas lentas la primera vez | Render despertando (free) o modelo cargándose en la GPU |
