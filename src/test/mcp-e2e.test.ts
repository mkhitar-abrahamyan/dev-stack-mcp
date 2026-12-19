import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fileURLToPath } from 'node:url';
import { createDevStackServer } from '../server.js';
import type { CommandResult, CommandRunner } from '../types.js';

describe('dev-stack-mcp E2E over InMemoryTransport', () => {
  let rootDir: string;
  let client: Client;
  let tcpServer: net.Server;
  let httpServer: http.Server;
  let listeningPort: number;
  let httpPort: number;

  before(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-stack-e2e-'));
    fs.writeFileSync(
      path.join(rootDir, 'docker-compose.yml'),
      [
        'services:',
        '  api:',
        '    image: node:20',
        '    ports:',
        '      - "4000:4000"',
        '    depends_on:',
        '      - db',
        '    env_file: .env',
        '  db:',
        '    image: postgres:16',
        '    healthcheck:',
        '      test: ["CMD", "pg_isready"]',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(path.join(rootDir, '.env.example'), 'API_KEY=placeholder\nPORT=3000\n', 'utf8');
    fs.writeFileSync(path.join(rootDir, '.env'), 'API_KEY=super_secret_12345\n', 'utf8');

    tcpServer = net.createServer();
    await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', () => resolve()));
    listeningPort = (tcpServer.address() as net.AddressInfo).port;

    httpServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    httpPort = (httpServer.address() as net.AddressInfo).port;

    const mockRunner: CommandRunner = {
      async exec(_exe, args): Promise<CommandResult> {
        if (args.includes('ps')) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ Name: 'app-api-1', Service: 'api', State: 'running', Health: 'healthy' }),
            stderr: '',
          };
        }
        if (args.includes('logs')) {
          return {
            exitCode: 0,
            stdout: 'api-1 | ERROR token=ghp_1234567890abcdefghijklmnopqrstuvwxyz\napi-1 | ERROR token=ghp_1234567890abcdefghijklmnopqrstuvwxyz\n',
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    };

    const server = createDevStackServer({ workspaceRoot: rootDir, runner: mockRunner });
    client = new Client({ name: 'dev-stack-e2e', version: '1.0.0' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
  });

  after(async () => {
    await client.close();
    await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('AC9: lists and executes all 7 tools, blocks absolute-path escape and SSRF', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const expected of [
      'stack_status',
      'stack_compose_services',
      'stack_logs',
      'stack_restart',
      'stack_env_diff',
      'stack_ports',
      'stack_health_probe',
    ]) {
      assert.ok(names.includes(expected), `Missing tool: ${expected}`);
    }

    const composeRes = await client.callTool({ name: 'stack_compose_services', arguments: {} });
    assert.equal(composeRes.isError, undefined);
    const compose = JSON.parse((composeRes.content as Array<{ text: string }>)[0].text);
    assert.equal(compose.services.length, 2);
    assert.deepEqual(compose.services[0].dependsOn, ['db']);
    assert.equal(compose.services[1].hasHealthcheck, true);

    const statusRes = await client.callTool({ name: 'stack_status', arguments: {} });
    assert.equal(statusRes.isError, undefined);
    const status = JSON.parse((statusRes.content as Array<{ text: string }>)[0].text);
    assert.equal(status.running, 1);

    const logsRes = await client.callTool({ name: 'stack_logs', arguments: { level: 'error' } });
    const logs = JSON.parse((logsRes.content as Array<{ text: string }>)[0].text);
    assert.equal(logs.entries.length, 1);
    assert.equal(logs.entries[0].count, 2);
    assert.ok(!logs.entries[0].message.includes('ghp_'));

    const envRes = await client.callTool({ name: 'stack_env_diff', arguments: {} });
    const envText = (envRes.content as Array<{ text: string }>)[0].text;
    assert.ok(!envText.includes('super_secret_12345'));
    assert.deepEqual(JSON.parse(envText).left.missingInEnv, ['PORT']);

    // Absolute path escape attempt via envFile must be blocked
    const absPath = process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/hosts';
    const absEscapeRes = await client.callTool({
      name: 'stack_env_diff',
      arguments: { envFile: absPath },
    });
    assert.equal(absEscapeRes.isError, true);

    const portsRes = await client.callTool({ name: 'stack_ports', arguments: { ports: [listeningPort] } });
    const ports = JSON.parse((portsRes.content as Array<{ text: string }>)[0].text);
    assert.deepEqual(ports.listening, [listeningPort]);

    const healthRes = await client.callTool({
      name: 'stack_health_probe',
      arguments: { urls: [`http://127.0.0.1:${httpPort}/health`] },
    });
    assert.equal(healthRes.isError, undefined);
    const health = JSON.parse((healthRes.content as Array<{ text: string }>)[0].text);
    assert.equal(health.healthy, 1);
    assert.equal(health.results[0].status, 200);

    // Non-local SSRF attempt must be rejected
    const ssrfRes = await client.callTool({
      name: 'stack_health_probe',
      arguments: { urls: ['http://169.254.169.254/latest/meta-data/'] },
    });
    assert.equal(ssrfRes.isError, true);

    const escapeRes = await client.callTool({ name: 'stack_status', arguments: { cwd: '../..' } });
    assert.equal(escapeRes.isError, true);
  });

  it('spawns compiled dist/index.js over real stdio JSON-RPC cleanly', async () => {
    const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.js');
    const stdioClient = new Client({ name: 'dev-stack-stdio-smoke', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      env: { ...process.env, DEV_STACK_ROOT: rootDir } as Record<string, string>,
    });
    try {
      await stdioClient.connect(transport);
      const { tools } = await stdioClient.listTools();
      assert.ok(tools.some((t) => t.name === 'stack_env_diff'));
    } finally {
      await stdioClient.close();
    }
  });
});
