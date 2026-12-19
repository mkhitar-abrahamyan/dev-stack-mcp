import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { detectComposeFile } from './docker.js';
import { SafetyError } from './safety.js';

export interface ComposeServiceDefinition {
  name: string;
  image?: string;
  build?: string;
  containerName?: string;
  ports: string[];
  dependsOn: string[];
  envFiles: string[];
  hasHealthcheck: boolean;
}

export interface ComposeInspectionResult {
  cwd: string;
  composeFile: string;
  services: ComposeServiceDefinition[];
}

function unquote(val: string): string {
  const s = val.trim().replace(/\s+#.*$/, '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Dependency-free parser for standard docker-compose.yml `services:` blocks.
 * Strictly scopes property parsing to the service property indent level so nested
 * blocks (`environment`, `deploy`, `healthcheck`, `labels`) never collide with service keys,
 * and NEVER reads or returns `environment:` values.
 */
export function parseComposeYaml(content: string): ComposeServiceDefinition[] {
  const lines = content.split(/\r?\n/);
  const services: ComposeServiceDefinition[] = [];

  let inServices = false;
  let current: ComposeServiceDefinition | null = null;
  let serviceIndent = -1;
  let propIndent = -1;
  let activeSubBlock: 'ports' | 'dependsOn' | 'envFiles' | 'build' | 'ignore' | null = null;
  let subBlockIndent = -1;

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const indent = rawLine.match(/^(\s*)/)?.[1].length ?? 0;
    const trimmed = rawLine.trim();

    if (indent === 0) {
      if (/^services\s*:\s*$/.test(trimmed)) {
        inServices = true;
        current = null;
        serviceIndent = -1;
        propIndent = -1;
        activeSubBlock = null;
      } else {
        inServices = false;
        current = null;
        activeSubBlock = null;
      }
      continue;
    }

    if (!inServices) continue;

    if (serviceIndent === -1 && indent > 0) {
      serviceIndent = indent;
    }

    if (indent === serviceIndent) {
      const m = /^([a-zA-Z0-9._-]+)\s*:\s*$/.exec(trimmed);
      if (m) {
        current = {
          name: m[1],
          ports: [],
          dependsOn: [],
          envFiles: [],
          hasHealthcheck: false,
        };
        services.push(current);
        propIndent = -1;
        activeSubBlock = null;
        subBlockIndent = -1;
      }
      continue;
    }

    if (!current || indent < serviceIndent) continue;

    if (propIndent === -1 && indent > serviceIndent) {
      propIndent = indent;
    }

    if (activeSubBlock && indent > subBlockIndent) {
      if (activeSubBlock === 'ignore') continue;
      if (activeSubBlock === 'build') {
        const ctxMatch = /^context\s*:\s*(.+)$/.exec(trimmed);
        if (ctxMatch) current.build = unquote(ctxMatch[1]);
        continue;
      }
      if (trimmed.startsWith('- ')) {
        const item = unquote(trimmed.slice(2));
        if (item) current[activeSubBlock].push(item);
        continue;
      }
      if (activeSubBlock === 'dependsOn' && indent === subBlockIndent + 2) {
        const depKey = /^([a-zA-Z0-9._-]+)\s*:/.exec(trimmed);
        if (depKey) current.dependsOn.push(depKey[1]);
      }
      continue;
    }

    // Only parse keys at the service's direct property indentation level
    if (indent !== propIndent) continue;

    activeSubBlock = null;
    subBlockIndent = -1;

    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();

    if (key === 'image' && val) current.image = unquote(val);
    else if (key === 'build') {
      if (val) {
        current.build = unquote(val);
      } else {
        current.build = '(object)';
        activeSubBlock = 'build';
        subBlockIndent = indent;
      }
    } else if (key === 'container_name' && val) current.containerName = unquote(val);
    else if (key === 'healthcheck') {
      current.hasHealthcheck = true;
      activeSubBlock = 'ignore';
      subBlockIndent = indent;
    } else if (key === 'ports') {
      activeSubBlock = 'ports';
      subBlockIndent = indent;
    } else if (key === 'depends_on') {
      activeSubBlock = 'dependsOn';
      subBlockIndent = indent;
    } else if (key === 'env_file') {
      if (val) {
        current.envFiles.push(unquote(val));
      } else {
        activeSubBlock = 'envFiles';
        subBlockIndent = indent;
      }
    } else if (!val) {
      // Ignore nested blocks like environment:, volumes:, deploy:, labels:
      activeSubBlock = 'ignore';
      subBlockIndent = indent;
    }
  }

  return services;
}

export function inspectComposeFile(
  cwd: string,
  explicitComposePath?: string,
): ComposeInspectionResult {
  const target = explicitComposePath ?? (() => {
    const detected = detectComposeFile(cwd);
    return detected ? path.join(cwd, detected) : null;
  })();

  if (!target || !existsSync(target)) {
    throw new SafetyError('COMPOSE_NOT_FOUND', `No docker-compose file found in ${cwd}.`);
  }

  const content = readFileSync(target, 'utf8');
  return {
    cwd,
    composeFile: target,
    services: parseComposeYaml(content),
  };
}
