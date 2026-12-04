# Versión fija de Bun (la misma que en desarrollo) para builds reproducibles.
FROM oven/bun:1.4.5 AS base
WORKDIR /app

# Tailscale (modo userspace) para alcanzar Ollama en el servidor de Zontec.
# Solo se usa si el servicio define TS_AUTHKEY; sin ella la app funciona igual.
COPY --from=docker.io/tailscale/tailscale:stable /usr/local/bin/tailscaled /usr/local/bin/tailscale /usr/local/bin/

# Solo dependencias de producción (no hay ninguna de runtime fuera de Bun).
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production

COPY --chown=bun:bun . .

# Sin root: Tailscale en modo userspace no lo necesita.
USER bun

EXPOSE 3000
CMD ["bun", "run", "index.ts"]
