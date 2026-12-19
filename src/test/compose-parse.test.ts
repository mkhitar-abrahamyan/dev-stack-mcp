import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseComposeYaml } from '../compose-parse.js';

describe('dev-stack offline docker-compose.yml parser', () => {
  it('parses build.context, ports, env_file, depends_on (list & map), and ignores nested environment secrets', () => {
    const yaml = [
      'services:',
      '  care-guide-api:',
      '    container_name: care-guide-api',
      '    build:',
      '      context: ./api',
      '      dockerfile: Dockerfile.dev',
      '    image: care-guide-api:latest',
      '    env_file: .env',
      '    environment:',
      '      JWT_SECRET: SUPER_SECRET_VALUE_999',
      '      image: should_not_override_service_image',
      '    ports:',
      "      - '1337:1337'",
      '    depends_on:',
      '      care-guide-db:',
      '        condition: service_healthy',
      '  care-guide-db:',
      '    image: postgres:17-alpine',
      '    healthcheck:',
      '      test: ["CMD-SHELL", "pg_isready"]',
      'volumes:',
      '  care-guide-db-data:',
    ].join('\n');

    const services = parseComposeYaml(yaml);
    assert.equal(services.length, 2);
    assert.equal(services[0].name, 'care-guide-api');
    assert.equal(services[0].build, './api');
    assert.equal(services[0].image, 'care-guide-api:latest');
    assert.deepEqual(services[0].ports, ['1337:1337']);
    assert.deepEqual(services[0].dependsOn, ['care-guide-db']);
    assert.deepEqual(services[0].envFiles, ['.env']);
    assert.equal(services[1].hasHealthcheck, true);
    assert.ok(!JSON.stringify(services).includes('SUPER_SECRET_VALUE_999'));
  });
});
