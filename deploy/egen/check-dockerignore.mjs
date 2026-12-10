#!/usr/bin/env node
// Fails when a COPY source of deploy/egen/Dockerfile is excluded by the root .dockerignore (the "not found" a
// Docker build reports for a file that is in the repository). Docker's rule: the last matching line wins, and a
// pattern matching a parent directory matches what is inside it.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SPECIAL = '\\^$.+()[]{}|';

function toRegExp(pattern) {
  const trimmed = pattern.replace(/^\/+|\/+$/g, '');
  let body = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const char = trimmed[i];
    if (trimmed.startsWith('**/', i)) {
      body += '(?:.*/)?';
      i += 2;
    } else if (trimmed.startsWith('**', i)) {
      body += '.*';
      i += 1;
    } else if (char === '*') body += '[^/]*';
    else if (char === '?') body += '[^/]';
    else body += SPECIAL.includes(char) ? `\\${char}` : char;
  }
  return new RegExp(`^${body}$`);
}

function isIgnored(file, rules) {
  const parents = file.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'));
  let ignored = false;
  for (const rule of rules) {
    const negated = rule.startsWith('!');
    const regexp = toRegExp(negated ? rule.slice(1) : rule);
    if (parents.some((candidate) => regexp.test(candidate))) ignored = !negated;
  }
  return ignored;
}

const rules = readFileSync(path.join(root, '.dockerignore'), 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'));

const sources = readFileSync(path.join(root, 'deploy/egen/Dockerfile'), 'utf8')
  .split('\n')
  .filter((line) => /^COPY\s/.test(line) && !line.includes('--from='))
  .map((line) => line.split(/\s+/).filter((word) => !word.startsWith('--')))
  .flatMap((words) => words.slice(1, -1));

const failures = [];
for (const source of sources) {
  if (!existsSync(path.join(root, source))) failures.push(`${source}: does not exist`);
  else if (isIgnored(source, rules)) failures.push(`${source}: excluded by .dockerignore`);
}
for (const secret of ['.env', 'deploy/egen/.env', 'server/config/config.json', 'webapp/node_modules/x']) {
  if (!isIgnored(secret, rules)) failures.push(`${secret}: must be excluded but is not`);
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`dockerignore ok (${sources.length} COPY sources reach the build context)`);
