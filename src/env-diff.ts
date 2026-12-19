import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { EnvDiffSummary, PairedEnvDiffResult } from './types.js';

interface ParsedEnvKeyMeta {
  isEmpty: boolean;
  isPlaceholder: boolean;
}

const ENV_KEY_RE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const PLACEHOLDER_RE =
  /^(?:your[-_ ]|replace[-_ ]|change[-_ ]?me|todo|xxx+|placeholder|<[^>]+>|\$\{[^}]+\}|example[-_])/i;

/**
 * Parses an env file strictly into key metadata.
 * Raw secret values are NEVER retained in memory beyond the single-line classification check.
 */
export function parseEnvKeysOnly(content: string): Map<string, ParsedEnvKeyMeta> {
  const keys = new Map<string, ParsedEnvKeyMeta>();
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = ENV_KEY_RE.exec(trimmed);
    if (!match) continue;
    const key = match[1];
    let val = (match[2] ?? '').trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1).trim();
    } else {
      const commentIdx = val.indexOf(' #');
      if (commentIdx >= 0) val = val.slice(0, commentIdx).trim();
    }
    keys.set(key, {
      isEmpty: val.length === 0,
      isPlaceholder: val.length > 0 && PLACEHOLDER_RE.test(val),
    });
  }
  return keys;
}

function readEnvFileKeys(filePath: string): { exists: boolean; keys: Map<string, ParsedEnvKeyMeta> } {
  if (!existsSync(filePath)) return { exists: false, keys: new Map() };
  return { exists: true, keys: parseEnvKeysOnly(readFileSync(filePath, 'utf8')) };
}

const ENV_FILE_CANDIDATES = ['.env', '.env.local', '.env.development.local', '.env.development'];
const EXAMPLE_FILE_CANDIDATES = [
  '.env.example',
  'example.env.local',
  '.env.local.example',
  '.env.sample',
  '.env.template',
];

export function detectEnvFile(dir: string, explicit?: string): string {
  if (explicit) return path.resolve(dir, explicit);
  for (const name of ENV_FILE_CANDIDATES) {
    const candidate = path.resolve(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return path.resolve(dir, '.env');
}

export function detectExampleEnvFile(dir: string, explicit?: string): string {
  if (explicit) return path.resolve(dir, explicit);
  for (const name of EXAMPLE_FILE_CANDIDATES) {
    const candidate = path.resolve(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return path.resolve(dir, '.env.example');
}

export function diffEnvFiles(
  dir: string,
  envFileName?: string,
  exampleFileName?: string,
): EnvDiffSummary {
  const envPath = detectEnvFile(dir, envFileName);
  const examplePath = detectExampleEnvFile(dir, exampleFileName);

  const env = readEnvFileKeys(envPath);
  const example = readEnvFileKeys(examplePath);

  const missingInEnv: string[] = [];
  const extraInEnv: string[] = [];
  const emptyInEnv: string[] = [];
  const placeholderInEnv: string[] = [];
  let matchedCount = 0;

  for (const key of example.keys.keys()) {
    if (!env.keys.has(key)) missingInEnv.push(key);
    else matchedCount++;
  }

  for (const [key, meta] of env.keys.entries()) {
    if (example.exists && !example.keys.has(key)) extraInEnv.push(key);
    if (meta.isEmpty) emptyInEnv.push(key);
    else if (meta.isPlaceholder) placeholderInEnv.push(key);
  }

  missingInEnv.sort();
  extraInEnv.sort();
  emptyInEnv.sort();
  placeholderInEnv.sort();

  return {
    envFile: envPath,
    exampleFile: examplePath,
    envExists: env.exists,
    exampleExists: example.exists,
    missingInEnv,
    extraInEnv,
    emptyInEnv,
    placeholderInEnv,
    matchedCount,
  };
}

export function diffPairedEnv(opts: {
  dir: string;
  envFile?: string;
  exampleFile?: string;
  compareDir?: string;
  compareEnvFile?: string;
  compareExampleFile?: string;
}): PairedEnvDiffResult {
  const left = diffEnvFiles(opts.dir, opts.envFile, opts.exampleFile);
  if (!opts.compareDir) {
    return { left };
  }

  const right = diffEnvFiles(
    opts.compareDir,
    opts.compareEnvFile,
    opts.compareExampleFile,
  );

  const leftKeys = readEnvFileKeys(left.envFile).keys;
  const rightKeys = readEnvFileKeys(right.envFile).keys;

  const sharedKeys = [...leftKeys.keys()].filter((k) => rightKeys.has(k)).sort();
  const onlyInLeft = [...leftKeys.keys()].filter((k) => !rightKeys.has(k)).sort();
  const onlyInRight = [...rightKeys.keys()].filter((k) => !leftKeys.has(k)).sort();

  return { left, right, sharedKeys, onlyInLeft, onlyInRight };
}
