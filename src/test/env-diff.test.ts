import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { diffPairedEnv } from '../env-diff.js';

describe('dev-stack secret-safe .env diff', () => {
  let rootDir: string;

  before(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-stack-env-'));
    fs.mkdirSync(path.join(rootDir, 'api'));
    fs.mkdirSync(path.join(rootDir, 'web'));

    fs.writeFileSync(
      path.join(rootDir, 'api', '.env.example'),
      ['DATABASE_URL=postgres://user:pass@localhost:5432/db', 'JWT_SECRET=change_me', 'PORT=4000', 'REDIS_URL='].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(rootDir, 'api', '.env'),
      [
        'DATABASE_URL=postgres://prod:ULTRA_SECRET_DB_999@10.0.0.1:5432/app',
        'JWT_SECRET=your_jwt_secret_here',
        'PORT=',
        'EXTRA_API_TOKEN=sk-proj-TOPSECRETVALUE1234567890',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(rootDir, 'web', '.env'),
      ['NEXT_PUBLIC_API_URL=http://localhost:4000', 'PORT=3000'].join('\n'),
      'utf8',
    );
  });

  after(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('AC5: reports missing, extra, empty, and placeholder keys with ZERO secret values in output', () => {
    const res = diffPairedEnv({
      dir: path.join(rootDir, 'api'),
      compareDir: path.join(rootDir, 'web'),
    });

    assert.deepEqual(res.left.missingInEnv, ['REDIS_URL']);
    assert.deepEqual(res.left.extraInEnv, ['EXTRA_API_TOKEN']);
    assert.deepEqual(res.left.emptyInEnv, ['PORT']);
    assert.deepEqual(res.left.placeholderInEnv, ['JWT_SECRET']);
    assert.equal(res.left.matchedCount, 3);
    assert.deepEqual(res.sharedKeys, ['PORT']);

    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes('ULTRA_SECRET_DB_999'));
    assert.ok(!serialized.includes('TOPSECRETVALUE1234567890'));
    assert.ok(!serialized.includes('your_jwt_secret_here'));
  });

  it('auto-detects Next.js .env.local and example.env.local across paired api/web repos', () => {
    const nextWeb = path.join(rootDir, 'next-web');
    fs.mkdirSync(nextWeb);
    fs.writeFileSync(path.join(nextWeb, 'example.env.local'), 'NEXT_PUBLIC_API_URL=\nNEXT_PUBLIC_SENTRY_DSN=\n', 'utf8');
    fs.writeFileSync(path.join(nextWeb, '.env.local'), 'NEXT_PUBLIC_API_URL=http://localhost:4000\n', 'utf8');

    const res = diffPairedEnv({
      dir: path.join(rootDir, 'api'),
      compareDir: nextWeb,
    });
    assert.equal(res.right?.envExists, true);
    assert.equal(res.right?.exampleExists, true);
    assert.deepEqual(res.right?.missingInEnv, ['NEXT_PUBLIC_SENTRY_DSN']);
    assert.ok(res.right?.envFile.endsWith('.env.local'));
    assert.ok(res.right?.exampleFile.endsWith('example.env.local'));
  });
});
