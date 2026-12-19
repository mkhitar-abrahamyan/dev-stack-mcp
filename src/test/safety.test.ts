import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  resolveContainedPath,
  SafetyError,
  validatePort,
  validateServiceName,
  validateSince,
} from '../safety.js';

describe('dev-stack safety guards', () => {
  let rootDir: string;

  before(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-stack-safety-'));
    fs.mkdirSync(path.join(rootDir, 'api'));
  });

  after(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('AC6: blocks path traversal outside workspace root', () => {
    assert.ok(resolveContainedPath(rootDir, 'api').endsWith('api'));
    assert.throws(
      () => resolveContainedPath(rootDir, '../outside'),
      (err: unknown) => err instanceof SafetyError && err.code === 'PATH_OUTSIDE_ROOT',
    );
  });

  it('AC6: rejects shell metacharacters in service names and since values', () => {
    assert.equal(validateServiceName('api-v2.worker_1'), 'api-v2.worker_1');
    for (const bad of ['api; rm -rf /', 'web && echo hi', '$(whoami)', '-rf', '']) {
      assert.throws(
        () => validateServiceName(bad),
        (err: unknown) => err instanceof SafetyError && err.code === 'INVALID_SERVICE_NAME',
      );
    }

    assert.equal(validateSince('15m'), '15m');
    assert.equal(validateSince('2026-12-19T12:00:00Z'), '2026-12-19T12:00:00Z');
    assert.throws(
      () => validateSince('5m; echo pwned'),
      (err: unknown) => err instanceof SafetyError && err.code === 'INVALID_SINCE',
    );
  });

  it('validates TCP port numbers', () => {
    assert.equal(validatePort(3000), 3000);
    assert.throws(() => validatePort(0), SafetyError);
    assert.throws(() => validatePort(70000), SafetyError);
  });
});
