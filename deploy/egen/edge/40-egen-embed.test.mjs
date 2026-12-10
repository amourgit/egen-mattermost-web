// Run with: node --test deploy/egen/edge/
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let out;
let snippet;

function run(env) {
  return execFileSync('sh', [path.join(here, '40-egen-embed.sh')], {
    env: {
      PATH: process.env.PATH,
      EGEN_OUT_DIR: out,
      EGEN_EMBED_SNIPPET: snippet,
      EGEN_CONFIG_TEMPLATE: path.join(here, 'egen-config.json.template'),
      ...env,
    },
    encoding: 'utf8',
  });
}

beforeEach(() => {
  const dir = mkdtempSync(path.join(tmpdir(), 'egen-edge-'));
  out = path.join(dir, 'egen');
  snippet = path.join(dir, 'egen-embed.conf');
});

describe('40-egen-embed.sh', () => {
  it('changes nothing without EGEN_FRAME_ANCESTORS', () => {
    run({ EGEN_PUBLIC_URL: 'https://chat.example.org' });
    assert.equal(existsSync(snippet), false);
    assert.equal(existsSync(path.join(out, 'egen-config.json')), false);
  });

  it('hides the legacy header, publishes origins and a well-formed declaration', () => {
    run({
      EGEN_FRAME_ANCESTORS: 'https://core.example.org, http://localhost:8080',
      EGEN_PUBLIC_URL: 'https://chat.example.org/',
      EGEN_APP_VERSION: '2.3.4',
    });
    assert.match(readFileSync(snippet, 'utf8'), /proxy_hide_header X-Frame-Options;/);
    assert.deepEqual(JSON.parse(readFileSync(path.join(out, 'egen-host-origins.json'), 'utf8')), {
      hostOrigins: ['https://core.example.org', 'http://localhost:8080'],
    });
    const manifest = JSON.parse(readFileSync(path.join(out, 'egen-config.json'), 'utf8'));
    assert.equal(manifest.url, 'https://chat.example.org');
    assert.equal(manifest.version, '2.3.4');
    assert.equal(manifest.route, 'chat');
    assert.deepEqual(manifest.capabilities, { navigation: {} });
  });

  it('ignores anything that is not an origin and stays closed when none is valid', () => {
    run({ EGEN_FRAME_ANCESTORS: '* http://evil.example.org https://ok.example.org/path https://a.example.org;x' });
    assert.equal(existsSync(snippet), false);
    assert.equal(existsSync(path.join(out, 'egen-host-origins.json')), false);
  });

  it('does not publish a declaration for a public URL that is not an origin', () => {
    run({ EGEN_FRAME_ANCESTORS: 'https://core.example.org', EGEN_PUBLIC_URL: 'http://chat.example.org' });
    assert.equal(existsSync(path.join(out, 'egen-config.json')), false);
    assert.equal(existsSync(path.join(out, 'egen-host-origins.json')), true);
  });
});
