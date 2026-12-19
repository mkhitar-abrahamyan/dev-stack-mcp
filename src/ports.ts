import net from 'node:net';
import { redactSecrets } from './redact.js';
import { SafetyError, validatePort } from './safety.js';
import type { PortProbeResult } from './types.js';

const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function validateLocalHost(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (!ALLOWED_LOCAL_HOSTS.has(normalized)) {
    throw new SafetyError(
      'NON_LOCAL_HOST',
      `Host "${host}" is not allowed. Only localhost / 127.0.0.1 / ::1 probes are permitted.`,
    );
  }
  return host.trim();
}

export function probePort(
  port: number,
  host = '127.0.0.1',
  timeoutMs = 500,
): Promise<PortProbeResult> {
  validatePort(port);
  const safeHost = validateLocalHost(host);
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    const finish = (status: 'listening' | 'free') => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ host: safeHost, port, status });
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish('listening'));
    socket.once('timeout', () => finish('free'));
    socket.once('error', () => finish('free'));
    socket.connect(port, safeHost);
  });
}

export async function probePorts(
  ports: number[],
  host = '127.0.0.1',
  timeoutMs = 500,
): Promise<{
  host: string;
  listening: number[];
  free: number[];
  results: PortProbeResult[];
}> {
  const safeHost = validateLocalHost(host);
  const uniquePorts = [...new Set(ports.map(validatePort))];
  const results = await Promise.all(uniquePorts.map((p) => probePort(p, safeHost, timeoutMs)));
  return {
    host: safeHost,
    listening: results.filter((r) => r.status === 'listening').map((r) => r.port),
    free: results.filter((r) => r.status === 'free').map((r) => r.port),
    results,
  };
}

export interface HttpHealthProbeResult {
  url: string;
  ok: boolean;
  status: number | null;
  latencyMs: number;
  bodySnippet?: string;
  error?: string;
}

export async function probeLocalHttpEndpoints(
  urls: string[],
  timeoutMs = 3000,
): Promise<{
  healthy: number;
  unhealthy: number;
  results: HttpHealthProbeResult[];
}> {
  const safeTimeout = Math.min(Math.max(timeoutMs, 100), 15_000);
  const validatedUrls = urls.map((raw) => {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new SafetyError('INVALID_URL', `Invalid URL: "${raw}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new SafetyError('INVALID_URL_PROTOCOL', `Only http/https URLs are allowed (got ${parsed.protocol}).`);
    }
    validateLocalHost(parsed.hostname);
    return parsed.toString();
  });

  const results = await Promise.all(
    validatedUrls.map(async (url): Promise<HttpHealthProbeResult> => {
      const start = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), safeTimeout);
      try {
        const res = await fetch(url, {
          method: 'GET',
          signal: ctrl.signal,
          redirect: 'manual',
        });
        const text = await res.text().catch(() => '');
        const snippet = redactSecrets(text.trim()).slice(0, 200);
        return {
          url: redactSecrets(url),
          ok: res.status >= 200 && res.status < 400,
          status: res.status,
          latencyMs: Date.now() - start,
          ...(snippet ? { bodySnippet: snippet } : {}),
        };
      } catch (err) {
        return {
          url: redactSecrets(url),
          ok: false,
          status: null,
          latencyMs: Date.now() - start,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  return {
    healthy: results.filter((r) => r.ok).length,
    unhealthy: results.filter((r) => !r.ok).length,
    results,
  };
}
