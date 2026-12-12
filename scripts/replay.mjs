#!/usr/bin/env node
// Replays Requests against the live ArcVault webhook and checks every outcome.
// Exits non-zero when any check fails.
//
// Usage: node scripts/replay.mjs
// ARCVAULT_WEBHOOK_URL overrides the webhook address.

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEBHOOK_URL = process.env.ARCVAULT_WEBHOOK_URL ?? 'http://127.0.0.1:5678/webhook/arcvault/requests';
const RECORDS_DIR = fileURLToPath(new URL('../records/', import.meta.url));

// Each payload breaks the Request contract in exactly the fields listed.
const INVALID_PAYLOADS = [
  {
    name: 'missing channel',
    body: { request_id: 'invalid-01', message: 'The export button does nothing.' },
    invalidFields: ['channel'],
  },
  {
    name: 'request ID with a path separator',
    body: {
      request_id: 'invalid-02/../../outside-records',
      channel: 'Email',
      message: 'The export button does nothing.',
    },
    invalidFields: ['request_id'],
  },
  {
    name: 'empty message',
    body: { request_id: 'invalid-03', channel: 'Web Form', message: ' \n\t ' },
    invalidFields: ['message'],
  },
  {
    name: 'over-long message',
    body: { request_id: 'invalid-04', channel: 'Support Portal', message: 'x'.repeat(5001) },
    invalidFields: ['message'],
  },
  {
    name: 'unparseable received_at',
    body: {
      request_id: 'invalid-05',
      channel: 'Email',
      message: 'The export button does nothing.',
      received_at: 'last Tuesday',
    },
    invalidFields: ['received_at'],
  },
  {
    name: 'every field invalid at once',
    body: { request_id: '', channel: 'Fax', message: '', received_at: 'soon' },
    invalidFields: ['request_id', 'channel', 'message', 'received_at'],
  },
];

try {
  const results = [];
  console.log('Invalid payloads: each must get a 400 naming exactly its invalid fields, and leave no file.');
  for (const payload of INVALID_PAYLOADS) {
    const failures = await checkInvalidPayload(payload);
    console.log(failures.length === 0 ? `  PASS  ${payload.name}` : `  FAIL  ${payload.name}: ${failures.join('; ')}`);
    results.push(failures.length === 0);
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed} of ${results.length} checks passed.`);
  process.exitCode = passed === results.length ? 0 : 1;
} catch (error) {
  console.error(`\nReplay stopped: ${error.message}`);
  process.exitCode = 1;
}

async function checkInvalidPayload({ body, invalidFields }) {
  const before = await snapshotRecords();
  const { status, json } = await post(body);
  const filesLeft = changedPaths(before, await snapshotRecords());

  const failures = [];
  if (status !== 400) failures.push(`expected HTTP 400, got ${status}`);
  const problems = Array.isArray(json?.problems) ? json.problems : [];
  const named = new Set(problems.map((problem) => problem.field));
  const unnamed = invalidFields.filter((field) => !named.has(field));
  const extra = [...named].filter((field) => !invalidFields.includes(field));
  if (unnamed.length > 0) failures.push(`problems do not name ${unnamed.join(', ')}`);
  if (extra.length > 0) failures.push(`problems wrongly name ${extra.join(', ')}`);
  if (problems.some((problem) => typeof problem.detail !== 'string' || problem.detail === '')) {
    failures.push('a problem has no detail');
  }
  if (filesLeft.length > 0) failures.push(`left files behind: ${filesLeft.join(', ')}`);
  return failures;
}

async function post(body) {
  let response;
  try {
    response = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error(
      `could not reach ${WEBHOOK_URL} (${error.cause?.code ?? error.message}). ` +
        'Is n8n running? Run: node scripts/setup.mjs',
    );
  }
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, json };
}

// Maps each file under records/ to its size and modification time.
async function snapshotRecords() {
  const snapshot = new Map();
  let paths;
  try {
    paths = await readdir(RECORDS_DIR, { recursive: true });
  } catch (error) {
    if (error.code === 'ENOENT') return snapshot;
    throw error;
  }
  for (const path of paths) {
    const info = await stat(join(RECORDS_DIR, path));
    if (info.isFile()) snapshot.set(path, `${info.size}:${info.mtimeMs}`);
  }
  return snapshot;
}

function changedPaths(before, after) {
  return [...after].filter(([path, version]) => before.get(path) !== version).map(([path]) => path);
}
