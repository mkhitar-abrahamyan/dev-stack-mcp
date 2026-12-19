import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { sanitizeLogLine } from './redact.js';
import { SafetyError, validateServiceName, validateSince } from './safety.js';
import type {
  CommandResult,
  CommandRunner,
  ServicePortMapping,
  ServiceStatus,
  StackStatusResult,
} from './types.js';

const execFileAsync = promisify(execFile);

export class NodeCommandRunner implements CommandRunner {
  async exec(
    executable: string,
    args: string[],
    options: { cwd: string; timeoutMs?: number },
  ): Promise<CommandResult> {
    try {
      const { stdout, stderr } = await execFileAsync(executable, args, {
        cwd: options.cwd,
        shell: false,
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      return { exitCode: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
    } catch (err: unknown) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      if (e.code === 'ENOENT') {
        throw new SafetyError('DOCKER_NOT_FOUND', `Executable "${executable}" was not found on PATH.`);
      }
      return {
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: String(e.stdout ?? ''),
        stderr: String(e.stderr ?? e.message ?? ''),
      };
    }
  }
}

const COMPOSE_CANDIDATES = [
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
];

export function detectComposeFile(cwd: string, explicitFile?: string): string | null {
  if (explicitFile) return explicitFile;
  for (const name of COMPOSE_CANDIDATES) {
    if (existsSync(path.join(cwd, name))) return name;
  }
  return null;
}

function parseJsonOrNdjson(raw: string): Record<string, unknown>[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
    } catch {
      return [];
    }
  }
  const items: Record<string, unknown>[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    try {
      const parsed = JSON.parse(l);
      if (parsed && typeof parsed === 'object') items.push(parsed as Record<string, unknown>);
    } catch {
      // ignore non-JSON progress lines
    }
  }
  return items;
}

function normalizePublishers(raw: unknown): ServicePortMapping[] {
  if (!Array.isArray(raw)) return [];
  const ports: ServicePortMapping[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const published = typeof obj.PublishedPort === 'number' ? obj.PublishedPort : undefined;
    const target = typeof obj.TargetPort === 'number' ? obj.TargetPort : undefined;
    if (!published && !target) continue;
    ports.push({
      hostIp: typeof obj.URL === 'string' && obj.URL ? obj.URL : undefined,
      publishedPort: published || undefined,
      targetPort: target || undefined,
      protocol: typeof obj.Protocol === 'string' ? obj.Protocol : undefined,
    });
  }
  return ports;
}

export function parseComposePsOutput(raw: string): ServiceStatus[] {
  const rows = parseJsonOrNdjson(raw);
  return rows.map((row) => {
    const state = String(row.State ?? row.Status ?? 'unknown').toLowerCase();
    const health = String(row.Health ?? '').toLowerCase() || (state === 'running' ? 'none' : 'n/a');
    return {
      name: String(row.Name ?? row.Names ?? ''),
      service: String(row.Service ?? row.Name ?? ''),
      state,
      status: String(row.Status ?? row.State ?? ''),
      health,
      image: typeof row.Image === 'string' ? row.Image : undefined,
      exitCode: typeof row.ExitCode === 'number' ? row.ExitCode : undefined,
      ports: normalizePublishers(row.Publishers),
    };
  });
}

function assertDockerOk(res: CommandResult, context: string): void {
  if (res.exitCode !== 0) {
    const detail = sanitizeLogLine(res.stderr || res.stdout).trim();
    const daemonHint = /cannot connect to the docker daemon|pipe\/docker_engine|error during connect/i.test(
      detail,
    )
      ? ' (Is Docker Desktop running?)'
      : '';
    throw new SafetyError('DOCKER_COMMAND_FAILED', `${context} failed: ${detail}${daemonHint}`);
  }
}

export async function getStackStatus(
  runner: CommandRunner,
  cwd: string,
  composeFile?: string,
): Promise<StackStatusResult> {
  const detected = detectComposeFile(cwd, composeFile);
  let services: ServiceStatus[];

  if (detected) {
    const args = ['compose', '-f', detected, 'ps', '-a', '--format', 'json'];
    const res = await runner.exec('docker', args, { cwd });
    assertDockerOk(res, 'docker compose ps');
    services = parseComposePsOutput(res.stdout);
  } else {
    const res = await runner.exec('docker', ['ps', '-a', '--format', '{{json .}}'], { cwd });
    assertDockerOk(res, 'docker ps');
    services = parseComposePsOutput(res.stdout);
  }

  let running = 0;
  let restarting = 0;
  let unhealthy = 0;
  let stopped = 0;
  const crashLoopingServices: string[] = [];
  for (const s of services) {
    if (s.health === 'unhealthy' || /unhealthy/i.test(s.status)) unhealthy++;
    if (s.state === 'restarting' || /^restarting\b/i.test(s.status)) {
      restarting++;
      crashLoopingServices.push(s.service || s.name);
    } else if (s.state === 'running' || /^up\b/i.test(s.status)) {
      running++;
    } else {
      stopped++;
    }
  }

  return {
    cwd,
    composeFile: detected,
    running,
    restarting,
    unhealthy,
    stopped,
    crashLoopingServices,
    services,
  };
}

export async function fetchRawStackLogs(
  runner: CommandRunner,
  opts: {
    cwd: string;
    composeFile?: string;
    service?: string;
    since?: string;
    tail?: number;
  },
): Promise<{ raw: string; composeFile: string | null; service: string | null }> {
  const detected = detectComposeFile(opts.cwd, opts.composeFile);
  const service = opts.service ? validateServiceName(opts.service) : null;
  const since = opts.since ? validateSince(opts.since) : undefined;
  const tail = String(Math.min(Math.max(opts.tail ?? 500, 10), 5000));

  if (detected) {
    const args = ['compose', '-f', detected, 'logs', '--no-color', '--tail', tail];
    if (since) args.push('--since', since);
    if (service) args.push(service);
    const res = await runner.exec('docker', args, { cwd: opts.cwd, timeoutMs: 20_000 });
    assertDockerOk(res, 'docker compose logs');
    return { raw: `${res.stdout}\n${res.stderr}`.trim(), composeFile: detected, service };
  }

  if (!service) {
    throw new SafetyError(
      'COMPOSE_OR_SERVICE_REQUIRED',
      'No docker-compose file found in cwd; specify a container/service name.',
    );
  }
  const args = ['logs', '--tail', tail];
  if (since) args.push('--since', since);
  args.push(service);
  const res = await runner.exec('docker', args, { cwd: opts.cwd, timeoutMs: 20_000 });
  assertDockerOk(res, 'docker logs');
  return { raw: `${res.stdout}\n${res.stderr}`.trim(), composeFile: null, service };
}

export async function restartStackServices(
  runner: CommandRunner,
  opts: {
    cwd: string;
    composeFile?: string;
    services: string[];
    waitHealthy?: boolean;
    timeoutMs?: number;
    pollIntervalMs?: number;
  },
): Promise<{
  restarted: string[];
  healthy: boolean | null;
  status: StackStatusResult;
}> {
  if (!opts.services.length) {
    throw new SafetyError('NO_SERVICES', 'At least one service name is required to restart.');
  }
  const safeServices = opts.services.map(validateServiceName);
  const detected = detectComposeFile(opts.cwd, opts.composeFile);

  if (detected) {
    const res = await runner.exec('docker', ['compose', '-f', detected, 'restart', ...safeServices], {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 60_000,
    });
    assertDockerOk(res, 'docker compose restart');
  } else {
    const res = await runner.exec('docker', ['restart', ...safeServices], {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 60_000,
    });
    assertDockerOk(res, 'docker restart');
  }

  if (!opts.waitHealthy) {
    const status = await getStackStatus(runner, opts.cwd, detected ?? undefined);
    return { restarted: safeServices, healthy: null, status };
  }

  const deadline = Date.now() + Math.min(Math.max(opts.timeoutMs ?? 30_000, 1000), 120_000);
  const pollMs = Math.max(opts.pollIntervalMs ?? 500, 50);
  let lastStatus = await getStackStatus(runner, opts.cwd, detected ?? undefined);

  while (Date.now() < deadline) {
    const targets = lastStatus.services.filter(
      (s) => safeServices.includes(s.service) || safeServices.includes(s.name),
    );
    const allReady =
      targets.length >= safeServices.length &&
      targets.every(
        (s) =>
          (s.state === 'running' || /^up\b/i.test(s.status)) &&
          s.health !== 'unhealthy' &&
          s.health !== 'starting',
      );
    if (allReady) {
      return { restarted: safeServices, healthy: true, status: lastStatus };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    lastStatus = await getStackStatus(runner, opts.cwd, detected ?? undefined);
  }

  return { restarted: safeServices, healthy: false, status: lastStatus };
}
