#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { NodeCommandRunner } from './docker.js';
import { createDevStackServer } from './server.js';

async function runDoctor(): Promise<void> {
  const entryPath = fileURLToPath(import.meta.url).replace(/\\/g, '/');
  const runner = new NodeCommandRunner();
  const cwd = process.cwd();

  console.log('dev-stack-mcp doctor\n');
  console.log(`- Node.js: ${process.version}`);
  console.log(`- Workspace root: ${process.env.DEV_STACK_ROOT || cwd}`);

  try {
    const ver = await runner.exec('docker', ['--version'], { cwd, timeoutMs: 5000 });
    console.log(`- Docker CLI: ${ver.exitCode === 0 ? ver.stdout.trim() : 'error'}`);
  } catch {
    console.log('- Docker CLI: not found on PATH');
  }

  try {
    const comp = await runner.exec('docker', ['compose', 'version'], { cwd, timeoutMs: 5000 });
    console.log(`- Docker Compose: ${comp.exitCode === 0 ? comp.stdout.trim() : 'unavailable'}`);
  } catch {
    console.log('- Docker Compose: unavailable');
  }

  console.log('\nReady-to-paste MCP client config:\n');
  console.log(
    JSON.stringify(
      {
        mcpServers: {
          'dev-stack': {
            command: 'node',
            args: [entryPath],
            env: {
              DEV_STACK_ROOT: (process.env.DEV_STACK_ROOT || cwd).replace(/\\/g, '/'),
            },
          },
        },
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  if (process.argv.includes('--doctor')) {
    await runDoctor();
    return;
  }

  const server = createDevStackServer({
    workspaceRoot: process.env.DEV_STACK_ROOT || process.cwd(),
  });

  const transport = new StdioServerTransport();
  const cleanup = () => process.exit(0);
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  await server.connect(transport);
}

main().catch((err) => {
  console.error('dev-stack-mcp fatal error:', err);
  process.exit(1);
});
