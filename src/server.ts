import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { inspectComposeFile } from './compose-parse.js';
import {
  fetchRawStackLogs,
  getStackStatus,
  NodeCommandRunner,
  restartStackServices,
} from './docker.js';
import { diffPairedEnv } from './env-diff.js';
import { processLogs } from './logs.js';
import { probeLocalHttpEndpoints, probePorts } from './ports.js';
import {
  resolveContainedPath,
  SafetyError,
  validateExistingDir,
} from './safety.js';
import type { DevStackServerOptions, LogLevelFilter } from './types.js';

function jsonResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(err: unknown) {
  const payload =
    err instanceof SafetyError
      ? { error: err.code, message: err.message }
      : { error: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : String(err) };
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

async function withHandling<T>(fn: () => Promise<T> | T) {
  try {
    return jsonResult(await fn());
  } catch (err) {
    return errorResult(err);
  }
}

export function createDevStackServer(options: DevStackServerOptions = {}): McpServer {
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const runner = options.runner ?? new NodeCommandRunner();

  const server = new McpServer({
    name: 'dev-stack-mcp',
    version: '0.1.0',
  });

  const resolveContainedFile = (dir: string, fileName: string): string => {
    const candidate = path.resolve(dir, fileName);
    return resolveContainedPath(workspaceRoot, candidate);
  };

  const resolveComposeArg = (dir: string, composeFile?: string): string | undefined => {
    if (!composeFile) return undefined;
    const contained = resolveContainedFile(dir, composeFile);
    return path.relative(dir, contained);
  };

  server.tool(
    'stack_status',
    'Inspect running/stopped/unhealthy Docker Compose services (or local Docker containers) in a compact JSON summary',
    {
      cwd: z.string().optional().describe('Directory inside workspaceRoot containing docker-compose.yml'),
      composeFile: z.string().optional().describe('Optional explicit compose filename (e.g. docker-compose.dev.yml)'),
    },
    async (args) =>
      withHandling(async () => {
        const dir = validateExistingDir(workspaceRoot, args.cwd);
        const composeFile = resolveComposeArg(dir, args.composeFile);
        return getStackStatus(runner, dir, composeFile);
      }),
  );

  server.tool(
    'stack_compose_services',
    'Parse docker-compose.yml offline (no Docker daemon required) to list defined services, images, ports, depends_on, env_file refs, and healthcheck presence',
    {
      cwd: z.string().optional().describe('Directory inside workspaceRoot containing docker-compose.yml'),
      composeFile: z.string().optional().describe('Optional explicit compose filename'),
    },
    async (args) =>
      withHandling(() => {
        const dir = validateExistingDir(workspaceRoot, args.cwd);
        const composeAbs = args.composeFile ? resolveContainedFile(dir, args.composeFile) : undefined;
        return inspectComposeFile(dir, composeAbs);
      }),
  );

  server.tool(
    'stack_logs',
    'Fetch Docker Compose or container logs with ANSI stripped, secrets redacted, multiline stack traces grouped, filtered by level/grep, and consecutive duplicates collapsed',
    {
      cwd: z.string().optional().describe('Directory inside workspaceRoot containing docker-compose.yml'),
      composeFile: z.string().optional().describe('Optional explicit compose filename'),
      service: z.string().optional().describe('Optional compose service or container name'),
      since: z.string().optional().describe('Relative duration (e.g. 5m, 1h) or ISO-8601 timestamp'),
      level: z
        .enum(['all', 'warn', 'error'])
        .optional()
        .describe('Minimum log level filter: all | warn | error (default: all)'),
      grep: z.string().optional().describe('Case-insensitive substring filter'),
      maxLines: z.number().int().min(1).max(500).optional().describe('Max deduplicated entries returned (default: 80)'),
      tail: z.number().int().min(10).max(5000).optional().describe('Raw tail lines requested from Docker (default: 500)'),
    },
    async (args) =>
      withHandling(async () => {
        const dir = validateExistingDir(workspaceRoot, args.cwd);
        const composeFile = resolveComposeArg(dir, args.composeFile);
        const fetched = await fetchRawStackLogs(runner, {
          cwd: dir,
          composeFile,
          service: args.service,
          since: args.since,
          tail: args.tail,
        });
        return processLogs(fetched.raw, {
          cwd: dir,
          service: fetched.service,
          hasComposePrefix: fetched.composeFile !== null,
          level: (args.level ?? 'all') as LogLevelFilter,
          grep: args.grep,
          maxLines: args.maxLines,
        });
      }),
  );

  server.tool(
    'stack_restart',
    'Restart one or more Docker Compose services with optional health readiness polling',
    {
      cwd: z.string().optional().describe('Directory inside workspaceRoot containing docker-compose.yml'),
      composeFile: z.string().optional().describe('Optional explicit compose filename'),
      services: z.array(z.string().min(1)).min(1).describe('Service or container names to restart'),
      waitHealthy: z.boolean().optional().describe('Wait until restarted services report running and not unhealthy/starting'),
      timeoutMs: z.number().int().min(1000).max(120000).optional().describe('Restart/readiness timeout in ms (default: 30000)'),
    },
    async (args) =>
      withHandling(async () => {
        const dir = validateExistingDir(workspaceRoot, args.cwd);
        const composeFile = resolveComposeArg(dir, args.composeFile);
        return restartStackServices(runner, {
          cwd: dir,
          composeFile,
          services: args.services,
          waitHealthy: args.waitHealthy,
          timeoutMs: args.timeoutMs,
        });
      }),
  );

  server.tool(
    'stack_env_diff',
    'Compare .env (or .env.local) vs .env.example (or example.env.local), optionally across paired directories like api + web. Returns ONLY key names and empty/placeholder flags — NEVER secret values.',
    {
      cwd: z.string().optional().describe('Primary directory inside workspaceRoot'),
      envFile: z.string().optional().describe('Optional env file name (auto-detects .env / .env.local when omitted)'),
      exampleFile: z.string().optional().describe('Optional example env file name (auto-detects .env.example / example.env.local when omitted)'),
      compareDir: z.string().optional().describe('Optional second directory inside workspaceRoot (e.g. sibling web/api folder)'),
      compareEnvFile: z.string().optional().describe('Optional env file name in compareDir (auto-detects when omitted)'),
      compareExampleFile: z.string().optional().describe('Optional example env file name in compareDir (auto-detects when omitted)'),
    },
    async (args) =>
      withHandling(() => {
        const dir = validateExistingDir(workspaceRoot, args.cwd);
        const envPath = args.envFile ? resolveContainedFile(dir, args.envFile) : undefined;
        const examplePath = args.exampleFile ? resolveContainedFile(dir, args.exampleFile) : undefined;

        let compareDir: string | undefined;
        let compareEnvPath: string | undefined;
        let compareExamplePath: string | undefined;
        if (args.compareDir) {
          compareDir = validateExistingDir(workspaceRoot, args.compareDir);
          compareEnvPath = args.compareEnvFile
            ? resolveContainedFile(compareDir, args.compareEnvFile)
            : undefined;
          compareExamplePath = args.compareExampleFile
            ? resolveContainedFile(compareDir, args.compareExampleFile)
            : undefined;
        }

        return diffPairedEnv({
          dir,
          envFile: envPath,
          exampleFile: examplePath,
          compareDir,
          compareEnvFile: compareEnvPath,
          compareExampleFile: compareExamplePath,
        });
      }),
  );

  server.tool(
    'stack_ports',
    'Probe local TCP ports (localhost / 127.0.0.1 / ::1 only) to report which ports are listening vs free',
    {
      ports: z.array(z.number().int().min(1).max(65535)).min(1).max(50).describe('List of TCP ports to probe'),
      host: z.string().optional().describe('Localhost address to probe (default: 127.0.0.1)'),
      timeoutMs: z.number().int().min(50).max(5000).optional().describe('Per-port TCP connect timeout in ms (default: 500)'),
    },
    async (args) =>
      withHandling(() => probePorts(args.ports, args.host ?? '127.0.0.1', args.timeoutMs ?? 500)),
  );

  server.tool(
    'stack_health_probe',
    'Probe localhost HTTP/HTTPS health endpoints (strictly localhost / 127.0.0.1 / ::1 to prevent SSRF) returning status code, ok flag, latencyMs, and redacted snippet',
    {
      urls: z.array(z.string().min(1)).min(1).max(20).describe('Localhost HTTP(S) health URLs (e.g. http://127.0.0.1:4000/health)'),
      timeoutMs: z.number().int().min(100).max(15000).optional().describe('Per-endpoint timeout in ms (default: 3000)'),
    },
    async (args) => withHandling(() => probeLocalHttpEndpoints(args.urls, args.timeoutMs ?? 3000)),
  );

  return server;
}
