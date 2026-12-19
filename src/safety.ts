import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export class SafetyError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SafetyError';
  }
}

const SERVICE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SINCE_RE = /^[0-9]{1,6}[smhd]$|^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function realOrResolve(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function normalizeForCompare(p: string): string {
  const resolved = realOrResolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function resolveContainedPath(workspaceRoot: string, targetPath?: string): string {
  const rootReal = realOrResolve(path.resolve(workspaceRoot));
  const raw = targetPath ? path.resolve(rootReal, targetPath) : rootReal;
  const targetReal = realOrResolve(raw);

  const rootCmp = normalizeForCompare(rootReal);
  const targetCmp = normalizeForCompare(targetReal);

  const inside =
    targetCmp === rootCmp ||
    targetCmp.startsWith(rootCmp.endsWith(path.sep) ? rootCmp : `${rootCmp}${path.sep}`);

  if (!inside) {
    throw new SafetyError(
      'PATH_OUTSIDE_ROOT',
      `Path "${targetPath ?? ''}" resolves outside workspace root (${rootReal}).`,
    );
  }
  return targetReal;
}

export function validateExistingDir(workspaceRoot: string, targetDir?: string): string {
  const resolved = resolveContainedPath(workspaceRoot, targetDir);
  if (!existsSync(resolved)) {
    throw new SafetyError('DIR_NOT_FOUND', `Directory does not exist: ${resolved}`);
  }
  if (!statSync(resolved).isDirectory()) {
    throw new SafetyError('NOT_A_DIRECTORY', `Path is not a directory: ${resolved}`);
  }
  return resolved;
}

export function validateServiceName(name: string): string {
  const trimmed = name.trim();
  if (!SERVICE_NAME_RE.test(trimmed)) {
    throw new SafetyError(
      'INVALID_SERVICE_NAME',
      `Invalid service name "${name}". Only alphanumeric, ".", "_", "-" are allowed.`,
    );
  }
  return trimmed;
}

export function validateSince(since: string): string {
  const trimmed = since.trim();
  if (!SINCE_RE.test(trimmed)) {
    throw new SafetyError(
      'INVALID_SINCE',
      `Invalid since value "${since}". Expected relative duration (e.g. 5m, 1h) or ISO-8601 timestamp.`,
    );
  }
  return trimmed;
}

export function validatePort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new SafetyError('INVALID_PORT', `Port must be an integer between 1 and 65535 (got ${port}).`);
  }
  return port;
}
