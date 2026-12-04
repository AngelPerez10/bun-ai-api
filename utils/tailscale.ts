import { existsSync, rmSync } from 'node:fs';
import { config } from '../config';
import { errorMessage, logger } from './logger';

/**
 * Túnel Tailscale en modo *userspace* para alcanzar el servidor de Zontec (Ollama) desde Render.
 *
 * Render no permite crear interfaces de red, así que tailscaled expone un proxy HTTP local
 * (TS_HTTP_PROXY) y solo las peticiones a Ollama pasan por él; la nube sale directo.
 * Un supervisor reinicia tailscaled si muere y detecta cuándo vuelve a estar conectado.
 *
 * Sin TS_AUTHKEY (desarrollo local) no hace nada y Ollama se llama directo.
 */

const SOCKET = '/tmp/tailscaled.sock';
const UP_TIMEOUT_S = 45;
const SUPERVISE_EVERY_MS = 15000;
const MAX_BACKOFF_MS = 60000;

export type TailscaleState = 'disabled' | 'starting' | 'connected' | 'failed';

let state: TailscaleState = 'disabled';
let daemon: ReturnType<typeof Bun.spawn> | null = null;
let started = false;
let restartBackoffMs = 5000;

export function tailscaleState(): TailscaleState {
  return state;
}

/** Ollama solo es alcanzable por el túnel cuando hay TS_AUTHKEY. */
export function tailscaleRequired(): boolean {
  return !!config.tailscale.authKey;
}

/** URL del proxy HTTP de Tailscale, o null si el túnel no está conectado. */
export function tailscaleProxyUrl(): string | null {
  return state === 'connected' ? `http://${config.tailscale.httpProxy}` : null;
}

function binaries() {
  return { tailscaled: Bun.which('tailscaled'), tailscale: Bun.which('tailscale') };
}

async function isRunning(tailscale: string): Promise<boolean> {
  const proc = Bun.spawn([tailscale, `--socket=${SOCKET}`, 'status', '--json'], { stdout: 'pipe', stderr: 'ignore' });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return false;
  try {
    return JSON.parse(out).BackendState === 'Running';
  } catch {
    return false;
  }
}

async function launch(): Promise<void> {
  const { tailscaled, tailscale } = binaries();
  if (!tailscaled || !tailscale) {
    state = 'failed';
    logger.error('TS_AUTHKEY is set but tailscale binaries are missing (check the Dockerfile)');
    return;
  }

  state = 'starting';
  // Un socket de una ejecución anterior haría que `up` hable con un daemon inexistente.
  rmSync(SOCKET, { force: true });

  // Estado en memoria: con una llave efímera el nodo desaparece solo al apagarse el servicio.
  const proc = Bun.spawn(
    [
      tailscaled,
      '--tun=userspace-networking',
      `--outbound-http-proxy-listen=${config.tailscale.httpProxy}`,
      `--socket=${SOCKET}`,
      '--state=mem:',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  );
  daemon = proc;
  proc.exited.then(code => {
    if (daemon !== proc) return;
    daemon = null;
    state = 'failed';
    logger.error('tailscaled exited', { code });
  });

  const deadline = Date.now() + 10_000;
  while (!existsSync(SOCKET) && Date.now() < deadline) {
    await Bun.sleep(200);
  }

  const up = Bun.spawn(
    [
      tailscale,
      `--socket=${SOCKET}`,
      'up',
      `--auth-key=${config.tailscale.authKey}`,
      `--hostname=${config.tailscale.hostname}`,
      // Solo salimos hacia Ollama: nadie de la red privada puede conectarse a este nodo.
      '--shields-up',
      `--timeout=${UP_TIMEOUT_S}s`,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  const [stderr, code] = await Promise.all([new Response(up.stderr).text(), up.exited]);

  if (code === 0) {
    state = 'connected';
    restartBackoffMs = 5000;
    logger.info('Tailscale connected', { hostname: config.tailscale.hostname });
  } else if (daemon === proc) {
    // tailscaled sigue vivo: puede que conecte más tarde; el supervisor lo comprobará.
    state = 'failed';
    // stderr de `tailscale up` no incluye la llave.
    logger.error('tailscale up failed', { code, error: stderr.trim().slice(0, 500) });
  }
}

async function supervise(): Promise<void> {
  const { tailscale } = binaries();
  if (!tailscale || state === 'starting') return;

  if (!daemon) {
    await Bun.sleep(restartBackoffMs);
    restartBackoffMs = Math.min(restartBackoffMs * 2, MAX_BACKOFF_MS);
    logger.warn('Restarting tailscaled');
    await launch();
    return;
  }

  const running = await isRunning(tailscale);
  if (running && state !== 'connected') {
    state = 'connected';
    logger.info('Tailscale reconnected');
  } else if (!running && state === 'connected') {
    state = 'failed';
    logger.warn('Tailscale disconnected');
  }
}

/** Arranca el túnel (una sola vez) y su supervisor. No lanza excepciones. */
export async function startTailscale(): Promise<void> {
  if (!tailscaleRequired() || started) return;
  started = true;

  // Solo en el contenedor (Linux): en un equipo de desarrollo nunca se toca su Tailscale.
  if (process.platform !== 'linux') {
    state = 'failed';
    logger.warn('TS_AUTHKEY is ignored outside Linux; unset it to call Ollama directly');
    return;
  }

  try {
    await launch();
  } catch (err) {
    state = 'failed';
    logger.error('Tailscale startup error', { error: errorMessage(err) });
  }

  let supervising = false;
  setInterval(() => {
    if (supervising) return;
    supervising = true;
    supervise()
      .catch(err => logger.error('Tailscale supervisor error', { error: errorMessage(err) }))
      .finally(() => { supervising = false; });
  }, SUPERVISE_EVERY_MS).unref();
}
