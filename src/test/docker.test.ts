import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { getStackStatus, parseComposePsOutput, restartStackServices } from '../docker.js';
import type { CommandResult, CommandRunner } from '../types.js';

describe('dev-stack docker compose parser and orchestration', () => {
  let dir: string;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-stack-docker-'));
    fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services:\n  api:\n    image: node:20\n', 'utf8');
  });

  after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('parses both NDJSON and JSON-array docker compose ps outputs', () => {
    const ndjson = [
      JSON.stringify({
        Name: 'app-api-1',
        Service: 'api',
        State: 'running',
        Status: 'Up 2 minutes (healthy)',
        Health: 'healthy',
        Publishers: [{ URL: '127.0.0.1', PublishedPort: 4000, TargetPort: 4000, Protocol: 'tcp' }],
      }),
      JSON.stringify({
        Name: 'app-db-1',
        Service: 'db',
        State: 'exited',
        Status: 'Exited (1) 5 seconds ago',
        ExitCode: 1,
      }),
    ].join('\n');

    const parsed = parseComposePsOutput(ndjson);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].service, 'api');
    assert.equal(parsed[0].ports[0].publishedPort, 4000);
    assert.equal(parsed[1].state, 'exited');

    const arr = parseComposePsOutput(JSON.stringify([{ Name: 'web', Service: 'web', State: 'running' }]));
    assert.equal(arr.length, 1);
    assert.equal(arr[0].service, 'web');
  });

  it('AC4: getStackStatus & restartStackServices poll until healthy via mock runner', async () => {
    let psCalls = 0;
    const runner: CommandRunner = {
      async exec(_exe, args): Promise<CommandResult> {
        if (args.includes('restart')) {
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        psCalls++;
        const health = psCalls < 2 ? 'starting' : 'healthy';
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            Name: 'app-api-1',
            Service: 'api',
            State: 'running',
            Status: `Up 1s (${health})`,
            Health: health,
          }),
          stderr: '',
        };
      },
    };

    const status = await getStackStatus(runner, dir);
    assert.equal(status.running, 1);
    assert.equal(status.composeFile, 'docker-compose.yml');

    const restarted = await restartStackServices(runner, {
      cwd: dir,
      services: ['api'],
      waitHealthy: true,
      timeoutMs: 3000,
      pollIntervalMs: 50,
    });
    assert.equal(restarted.healthy, true);
    assert.deepEqual(restarted.restarted, ['api']);
  });

  it('surfaces restarting containers in restarting count and crashLoopingServices', async () => {
    const runner: CommandRunner = {
      async exec(): Promise<CommandResult> {
        return {
          exitCode: 0,
          stdout: [
            JSON.stringify({ Name: 'app-worker-1', Service: 'worker', State: 'restarting', Status: 'Restarting (1) 3 seconds ago' }),
            JSON.stringify({ Name: 'app-api-1', Service: 'api', State: 'running', Status: 'Up 5m', Health: 'healthy' }),
          ].join('\n'),
          stderr: '',
        };
      },
    };
    const status = await getStackStatus(runner, dir);
    assert.equal(status.running, 1);
    assert.equal(status.restarting, 1);
    assert.equal(status.stopped, 0);
    assert.deepEqual(status.crashLoopingServices, ['worker']);
  });
});
