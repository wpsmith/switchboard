#!/usr/bin/env node
// Refreshes the bundled Claude Code settings schema (spec 5.4, plan Task 4): node scripts/refresh-schema.mjs
// scripts/release.sh runs it before each build. It follows the 301 to www.schemastore.org, and fails (exit 1) unless
// the body is JSON with properties.permissions and $defs.permissionRule.pattern. A schema identical to the bundled one
// is left alone, fetchedAt included, so the release commits it only when it changed.
import fs from 'node:fs';
import path from 'node:path';

const URL = 'https://json.schemastore.org/claude-code-settings.json';
const dir = path.join(import.meta.dirname, '../resources/schemas');
const file = path.join(dir, 'claude-code-settings.json');

const fail = (why) => { console.error(`refresh-schema: ${why}`); process.exit(1); };

let res;
try {
  res = await fetch(URL, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
} catch (e) {
  fail(`could not fetch ${URL}: ${e.cause?.message ?? e.message}`);
}
if (res.status !== 200) fail(`${URL} answered ${res.status}`);
const text = await res.text();
let schema;
try { schema = JSON.parse(text); } catch { fail(`${res.url} is not JSON`); }
if (typeof schema?.properties?.permissions !== 'object' || typeof schema?.$defs?.permissionRule?.pattern !== 'string') {
  fail(`${res.url} has no properties.permissions or $defs.permissionRule.pattern`);
}

if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) {
  console.log('refresh-schema: unchanged');
} else {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, text);
  fs.writeFileSync(path.join(dir, 'claude-code-settings.meta.json'), `${JSON.stringify({ fetchedAt: Date.now() })}\n`);
  console.log(`refresh-schema: wrote ${path.relative(process.cwd(), file)} (${Buffer.byteLength(text)} bytes)`);
}
