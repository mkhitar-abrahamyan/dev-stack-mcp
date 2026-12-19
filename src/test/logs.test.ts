import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { processLogs } from '../logs.js';

describe('dev-stack log filtering, deduplication, and redaction', () => {
  it('AC4: strips ANSI, redacts secrets, filters errors, and collapses repeated lines', () => {
    const raw = [
      'api-1  | \u001b[32mINFO\u001b[0m Server listening on port 3000',
      'api-1  | \u001b[31mERROR\u001b[0m 2026-12-19T10:00:01Z Failed auth Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig12345678',
      'api-1  | \u001b[31mERROR\u001b[0m 2026-12-19T10:00:02Z Failed auth Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig12345678',
      'api-1  | \u001b[31mERROR\u001b[0m 2026-12-19T10:00:03Z Failed auth Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig12345678',
      'db-1   | WARN Connection slow postgres://admin:SuperPass123@db:5432/app',
      'api-1  | ERROR ECONNREFUSED 127.0.0.1:5432',
    ].join('\n');

    const errorsOnly = processLogs(raw, { cwd: '/app', service: null, level: 'error' });
    assert.equal(errorsOnly.entries.length, 2);
    assert.equal(errorsOnly.entries[0].count, 3);
    assert.equal(errorsOnly.entries[0].service, 'api-1');
    assert.ok(!errorsOnly.entries[0].message.includes('\u001b'));
    assert.ok(!errorsOnly.entries[0].message.includes('sig12345678'));
    assert.match(errorsOnly.entries[0].message, /REDACTED/);

    const warnAndErr = processLogs(raw, { cwd: '/app', service: null, level: 'warn' });
    assert.equal(warnAndErr.entries.length, 3);
    const dbEntry = warnAndErr.entries.find((e) => e.service === 'db-1');
    assert.ok(dbEntry);
    assert.ok(!dbEntry.message.includes('SuperPass123'));
    assert.match(dbEntry.message, /REDACTED_CREDS/);
  });

  it('caps output to maxLines and marks truncated=true', () => {
    const raw = Array.from({ length: 15 }, (_, i) => `api-1 | ERROR unique failure #${i}`).join('\n');
    const res = processLogs(raw, { cwd: '/app', service: null, level: 'error', maxLines: 5 });
    assert.equal(res.truncated, true);
    assert.equal(res.returnedEntries, 5);
    assert.match(res.entries[4].message, /#14/);
  });

  it('groups multiline stack traces with their parent error and collapses duplicate stack traces', () => {
    const raw = [
      'api-1 | ERROR 2026-12-19T10:00:01Z TypeError: Cannot read properties of undefined',
      'api-1 |     at UserService.find (/app/src/user.ts:42:10)',
      'api-1 |     code: ECONNREFUSED',
      'api-1 | ERROR 2026-12-19T10:00:02Z TypeError: Cannot read properties of undefined',
      'api-1 |     at UserService.find (/app/src/user.ts:42:10)',
      'api-1 |     code: ECONNREFUSED',
    ].join('\n');

    const res = processLogs(raw, { cwd: '/app', service: null, level: 'error' });
    assert.equal(res.entries.length, 1);
    assert.equal(res.entries[0].count, 2);
    assert.match(res.entries[0].message, /UserService\.find/);
    assert.match(res.entries[0].message, /code: ECONNREFUSED/);
  });

  it('does not misparse log-level prefixes or single-container pipes as compose service names', () => {
    const raw = [
      'INFO | Server booted',
      'ERROR | Database connection lost',
    ].join('\n');

    const single = processLogs(raw, { cwd: '/app', service: 'api', hasComposePrefix: false });
    assert.equal(single.entries.length, 2);
    assert.equal(single.entries[0].service, 'api');
    assert.equal(single.entries[0].message, 'INFO | Server booted');
    assert.equal(single.entries[1].level, 'error');
  });
});
