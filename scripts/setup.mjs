#!/usr/bin/env node
// Starts the local ArcVault stack and publishes the triage workflow. Safe to re-run.
//
//   1. Creates .env from .env.example and fills in every empty secret.
//   2. Starts n8n with Docker Compose and waits until it is ready.
//   3. Creates the n8n owner login from .env, unless an owner already exists.
//   4. Stores the Groq API key from .env as an n8n Header Auth credential, encrypted in n8n's store.
//   5. Imports the workflow from its committed export and publishes it.
//   6. Waits until n8n serves the version just published.
//
// Usage: node scripts/setup.mjs

import { spawnSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENV_FILE = join(ROOT, '.env');
const ENV_EXAMPLE_FILE = join(ROOT, '.env.example');
const N8N_DATA_DIR = join(ROOT, '.n8n');
const RECORDS_DIR = join(ROOT, 'records');
// Relative to ROOT: `docker compose cp` would read a Windows drive letter as a container name.
const WORKFLOW_FILE = 'workflows/arcvault-triage.json';
const WORKFLOW_FILE_IN_CONTAINER = '/tmp/arcvault-triage.json';

// The port is published on IPv4 loopback only, and `localhost` can resolve to IPv6 (::1) first,
// so this script calls 127.0.0.1. People open the editor at localhost, which browsers resolve to either.
const N8N_URL = 'http://127.0.0.1:5678';
const EDITOR_URL = 'http://localhost:5678';
const PLACEHOLDER_OWNER_EMAIL = 'owner@arcvault.example';
// The workflow export refers to the credential by this name only, so the key never appears in it.
const GROQ_CREDENTIAL_NAME = 'Groq API key';
const GROQ_CREDENTIAL_TYPE = 'httpHeaderAuth';

if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error(`Node.js 20 or later is required; this is ${process.version}.`);
  process.exit(1);
}

try {
  await main();
} catch (error) {
  console.error(`\nSetup failed: ${error.message}`);
  process.exit(1);
}

async function main() {
  const env = prepareEnvFile();
  // Create the mounted folders as the current user; Docker would create missing ones as root.
  mkdirSync(N8N_DATA_DIR, { recursive: true });
  mkdirSync(RECORDS_DIR, { recursive: true });

  console.log('\nStarting n8n...');
  docker(['compose', 'up', '--detach'], { showOutput: true });
  await waitForReadiness();

  console.log('Checking the owner login...');
  await ensureOwner(env);
  const sessionCookie = await logIn(env);

  console.log('Storing the Groq API key...');
  await ensureGroqCredential(env.GROQ_API_KEY, sessionCookie);

  console.log('Importing and publishing the workflow...');
  const workflowId = importWorkflow();
  docker(['compose', 'exec', '-T', 'n8n', 'n8n', 'publish:workflow', `--id=${workflowId}`]);
  await waitForPublication(workflowId, sessionCookie);

  console.log(`
ArcVault is ready.
  Editor:  ${EDITOR_URL}  (log in as ${env.N8N_OWNER_EMAIL}; the password is N8N_OWNER_PASSWORD in .env)
  Webhook: POST ${EDITOR_URL}/webhook/arcvault/requests`);
}

function prepareEnvFile() {
  if (!existsSync(ENV_FILE)) {
    writeFileSync(ENV_FILE, readFileSync(ENV_EXAMPLE_FILE, 'utf8'));
    console.log('Created .env from .env.example.');
  }
  chmodSync(ENV_FILE, 0o600); // .env holds secrets: readable by its owner only (Windows ignores this).
  const text = readFileSync(ENV_FILE, 'utf8');
  const env = parseEnv(text);

  if (!env.N8N_ENCRYPTION_KEY && existsSync(join(N8N_DATA_DIR, 'config'))) {
    throw new Error(
      '.env has no N8N_ENCRYPTION_KEY, but .n8n/ holds data encrypted with an earlier key. ' +
        'Restore the .env that created it, or delete the .n8n folder to start fresh.',
    );
  }

  const generators = {
    N8N_ENCRYPTION_KEY: () => randomBytes(32).toString('hex'),
    N8N_OWNER_EMAIL: () => PLACEHOLDER_OWNER_EMAIL,
    N8N_OWNER_PASSWORD: generatePassword,
  };
  const filled = {};
  for (const [key, generate] of Object.entries(generators)) {
    if (!env[key]) {
      env[key] = generate();
      filled[key] = env[key];
    }
  }
  if (Object.keys(filled).length > 0) {
    writeFileSync(ENV_FILE, setEnvValues(text, filled));
    console.log(`Wrote ${Object.keys(filled).join(', ')} to .env.`);
  }
  if (!env.GROQ_API_KEY) {
    throw new Error(
      '.env has no GROQ_API_KEY. Create a free key at https://console.groq.com/keys, ' +
        'set it as GROQ_API_KEY in .env, then re-run setup.',
    );
  }
  return env;
}

function parseEnv(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

// Fills each key's line in place, keeping comments and order; appends keys that have no line.
function setEnvValues(text, values) {
  const remaining = new Map(Object.entries(values));
  const lines = text.split(/\r?\n/).map((line) => {
    const key = /^\s*([A-Za-z_]\w*)\s*=/.exec(line)?.[1];
    if (!remaining.has(key)) return line;
    const value = remaining.get(key);
    remaining.delete(key);
    return `${key}=${value}`;
  });
  if (lines.at(-1) === '') lines.pop();
  for (const [key, value] of remaining) lines.push(`${key}=${value}`);
  return `${lines.join('\n')}\n`;
}

// n8n requires 8 to 64 characters, with at least one digit and one uppercase letter.
function generatePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  for (;;) {
    const password = Array.from({ length: 24 }, () => alphabet[randomInt(alphabet.length)]).join('');
    if (/\d/.test(password) && /[A-Z]/.test(password)) return password;
  }
}

function docker(args, { showOutput = false } = {}) {
  const result = spawnSync('docker', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: showOutput ? 'inherit' : 'pipe',
  });
  if (result.error) {
    throw new Error(`could not run docker (${result.error.message}). Is Docker installed and running?`);
  }
  if (result.status !== 0) {
    const output = showOutput ? '' : `:\n${`${result.stderr}${result.stdout}`.trim()}`;
    throw new Error(`\`docker ${args.join(' ')}\` failed${output}`);
  }
  return result.stdout;
}

async function waitForReadiness() {
  const ready = await waitFor(async () => {
    try {
      const response = await fetch(`${N8N_URL}/healthz/readiness`, { signal: AbortSignal.timeout(5_000) });
      return response.ok;
    } catch {
      return false; // Not accepting connections yet.
    }
  }, 180_000);
  if (!ready) {
    const logs = docker(['compose', 'logs', '--tail=25', 'n8n']);
    throw new Error(`n8n was not ready within 3 minutes. Its latest log lines:\n${logs}`);
  }
}

async function ensureOwner(env) {
  const settings = await n8nData('GET', '/rest/settings');
  if (settings.userManagement?.showSetupOnFirstLoad !== true) {
    console.log('  An owner already exists; keeping it.');
    return;
  }
  await n8nData('POST', '/rest/owner/setup', {
    body: {
      email: env.N8N_OWNER_EMAIL,
      firstName: 'ArcVault',
      lastName: 'Owner',
      password: env.N8N_OWNER_PASSWORD,
    },
  });
  console.log(`  Created the owner ${env.N8N_OWNER_EMAIL}.`);
}

async function logIn(env) {
  let response;
  try {
    response = await callN8n('POST', '/rest/login', {
      body: { emailOrLdapLoginId: env.N8N_OWNER_EMAIL, password: env.N8N_OWNER_PASSWORD },
    });
  } catch (error) {
    if (error.status !== 401) throw error;
    throw new Error(
      `n8n already has an owner, and the login in .env (${env.N8N_OWNER_EMAIL}) does not match it. ` +
        'Restore the .env that created this n8n data, or delete the .n8n folder and re-run setup to start fresh.',
    );
  }
  const authCookie = response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .find((cookie) => cookie.startsWith('n8n-auth='));
  if (!authCookie) throw new Error('n8n returned no session cookie after login.');
  return authCookie;
}

// Creates the credential, or updates it so a changed key in .env takes effect on re-run.
async function ensureGroqCredential(apiKey, sessionCookie) {
  const credential = {
    name: GROQ_CREDENTIAL_NAME,
    type: GROQ_CREDENTIAL_TYPE,
    data: { name: 'Authorization', value: `Bearer ${apiKey}` },
  };
  const existing = (await n8nData('GET', '/rest/credentials', { cookie: sessionCookie })).find(
    ({ name, type }) => name === GROQ_CREDENTIAL_NAME && type === GROQ_CREDENTIAL_TYPE,
  );
  if (existing) {
    await n8nData('PATCH', `/rest/credentials/${existing.id}`, { body: credential, cookie: sessionCookie });
    console.log(`  Updated the "${GROQ_CREDENTIAL_NAME}" credential.`);
  } else {
    await n8nData('POST', '/rest/credentials', { body: credential, cookie: sessionCookie });
    console.log(`  Created the "${GROQ_CREDENTIAL_NAME}" credential.`);
  }
}

function importWorkflow() {
  const { id } = JSON.parse(readFileSync(join(ROOT, WORKFLOW_FILE), 'utf8'));
  docker(['compose', 'cp', WORKFLOW_FILE, `n8n:${WORKFLOW_FILE_IN_CONTAINER}`]);
  // Import replaces the workflow with the same ID and leaves it unpublished.
  docker(['compose', 'exec', '-T', 'n8n', 'n8n', 'import:workflow', `--input=${WORKFLOW_FILE_IN_CONTAINER}`]);
  return id;
}

// n8n applies a CLI publish on its next poll (every 15 seconds by default). Until then it may
// still serve the previous version, so wait for the version this import created to go live.
async function waitForPublication(workflowId, sessionCookie) {
  const { versionId } = await n8nData('GET', `/rest/workflows/${workflowId}`, { cookie: sessionCookie });
  let lastStatus;
  const published = await waitFor(async () => {
    lastStatus = await n8nData('GET', `/rest/workflows/${workflowId}/publication-status`, {
      cookie: sessionCookie,
    });
    return (
      lastStatus.status === 'published' &&
      lastStatus.pendingVersionId === null &&
      lastStatus.liveVersionId === versionId
    );
  }, 60_000);
  if (!published) {
    const triggerErrors = (lastStatus?.triggers ?? []).map((trigger) => trigger.errorMessage).filter(Boolean);
    throw new Error(
      `the workflow was not live within 60 seconds (publication status: ${lastStatus?.status}` +
        `${triggerErrors.length > 0 ? `; ${triggerErrors.join('; ')}` : ''}).`,
    );
  }
}

// Calls n8n's REST API. Throws on an error status, with the status on the error.
async function callN8n(method, path, { body, cookie } = {}) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${N8N_URL}${path}`, {
    method,
    headers,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const error = new Error(`${method} ${path} returned ${response.status}: ${(await response.text()).slice(0, 500)}`);
    error.status = response.status;
    throw error;
  }
  return response;
}

// n8n's REST API wraps every response body in { data }.
async function n8nData(method, path, options) {
  const response = await callN8n(method, path, options);
  return (await response.json()).data;
}

async function waitFor(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}
