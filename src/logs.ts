import { sanitizeLogLine } from './redact.js';
import type { LogEntry, LogLevelFilter, StackLogsResult } from './types.js';

const COMPOSE_PREFIX_RE = /^([a-zA-Z0-9._-]+)\s*\|\s?(.*)$/;
const LOG_LEVEL_TOKENS = new Set(['INFO', 'WARN', 'WARNING', 'ERROR', 'ERR', 'DEBUG', 'TRACE', 'FATAL']);
const ERROR_RE = /\b(error|err|fatal|exception|traceback|panic|unhandled|econnrefused|enoent|sigkill|oom)\b/i;
const WARN_RE = /\b(warn|warning|deprecated|retry|retrying|timeout)\b/i;
const CONTINUATION_RE = /^(?:\s{2,}|\tat\s|at\s+\S+|Caused by:|File\s+"|Traceback\b)/;

const MAX_CONTINUATION_LINES = 12;

function classifyLevel(message: string): 'error' | 'warn' | 'info' {
  if (ERROR_RE.test(message)) return 'error';
  if (WARN_RE.test(message)) return 'warn';
  return 'info';
}

function normalizeForDedup(message: string): string {
  return message
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, '<TS>')
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '<TIME>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/\b\d+ms\b/g, '<MS>')
    .trim();
}

function matchesFilter(level: 'error' | 'warn' | 'info', filter: LogLevelFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'error') return level === 'error';
  return level === 'error' || level === 'warn';
}

interface RawGroupedEntry {
  service: string | null;
  level: 'error' | 'warn' | 'info';
  lines: string[];
}

export function processLogs(
  raw: string,
  opts: {
    cwd: string;
    service: string | null;
    hasComposePrefix?: boolean;
    level?: LogLevelFilter;
    grep?: string;
    maxLines?: number;
  },
): StackLogsResult {
  const levelFilter = opts.level ?? 'all';
  const maxLines = Math.min(Math.max(opts.maxLines ?? 80, 1), 500);
  const grepLower = opts.grep?.trim().toLowerCase() || null;
  const parsePrefix = opts.hasComposePrefix ?? true;

  const rawLines = raw ? raw.split(/\r?\n/).filter((l) => l.trim().length > 0) : [];

  // Phase 1: group multiline stack traces / indented continuation lines under their parent entry
  const grouped: RawGroupedEntry[] = [];
  for (const line of rawLines) {
    const clean = sanitizeLogLine(line);
    const rawPrefixMatch = parsePrefix ? COMPOSE_PREFIX_RE.exec(clean) : null;
    const prefixMatch =
      rawPrefixMatch && !LOG_LEVEL_TOKENS.has(rawPrefixMatch[1].toUpperCase())
        ? rawPrefixMatch
        : null;
    const service = prefixMatch ? prefixMatch[1] : opts.service;
    const rawMsg = prefixMatch ? prefixMatch[2] : clean;
    const trimmed = rawMsg.trim();
    if (!trimmed) continue;

    const prev = grouped[grouped.length - 1];
    const isContinuation =
      prev &&
      prev.service === service &&
      prev.lines.length < MAX_CONTINUATION_LINES &&
      CONTINUATION_RE.test(rawMsg);

    if (isContinuation) {
      prev.lines.push(trimmed);
      if (classifyLevel(trimmed) === 'error') prev.level = 'error';
      continue;
    }

    grouped.push({
      service,
      level: classifyLevel(trimmed),
      lines: [trimmed],
    });
  }

  // Phase 2: filter and deduplicate consecutive identical (normalized) entries
  const deduped: Array<LogEntry & { _key: string }> = [];
  for (const entry of grouped) {
    if (!matchesFilter(entry.level, levelFilter)) continue;
    const message = entry.lines.join('\n');
    if (
      grepLower &&
      !message.toLowerCase().includes(grepLower) &&
      !(entry.service?.toLowerCase().includes(grepLower))
    ) {
      continue;
    }

    const key = `${entry.service ?? ''}::${normalizeForDedup(message)}`;
    const prev = deduped[deduped.length - 1];
    if (prev && prev._key === key) {
      prev.count++;
    } else {
      deduped.push({
        service: entry.service,
        level: entry.level,
        message,
        count: 1,
        _key: key,
      });
    }
  }

  const truncated = deduped.length > maxLines;
  const sliced = truncated ? deduped.slice(-maxLines) : deduped;

  return {
    cwd: opts.cwd,
    service: opts.service,
    level: levelFilter,
    totalRawLines: rawLines.length,
    returnedEntries: sliced.length,
    truncated,
    entries: sliced.map(({ _key: _ignored, ...entry }) => entry),
  };
}
