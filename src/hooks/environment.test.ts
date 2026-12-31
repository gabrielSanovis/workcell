import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Manifest } from '../board/manifest.js';
import { Diagnostics } from '../config/diagnostics.js';
import { parseFactoryConfig } from '../config/factory-config.js';
import { denied, KEY } from '../testing/forge-session.js';
import { PROJECT_CONFIG_V4, writeTree } from '../testing/fixtures.js';
import { GITHUB_KIND, sdlcSession } from '../testing/sdlc.js';

/** Where a station tests (#92): the hosts of the plant, the settings of its session, and the hook that asks for them. */

function read(environment: string) {
  const diag = new Diagnostics();
  const config = parseFactoryConfig(`${PROJECT_CONFIG_V4}stations:\n  refinar:\n    environment: ${environment}\n`, diag);
  return { environment: config?.stations.refinar?.environment, errors: diag.errors.map((e) => `${e.field.replace('stations.refinar.environment', '')} ${e.code}`) };
}

test('environment: a name and exact hosts, in order and once', () => {
  assert.deepEqual(read('{ name: staging, hosts: [b.shop.example, a.shop.example, b.shop.example] }'), { environment: { name: 'staging', hosts: ['a.shop.example', 'b.shop.example'] }, errors: [] });
  assert.deepEqual(read('{ name: local }'), { environment: { name: 'local' }, errors: [] });
  assert.deepEqual(read('{ name: local, hosts: [] }'), { environment: { name: 'local', hosts: [] }, errors: [] });
});

test('environment: production, a scope wider than a host, and another computer without its hosts are refused', () => {
  for (const name of ['production', 'prod', 'Production']) assert.deepEqual(read(`{ name: ${name}, hosts: [shop.example] }`).errors, ['.name production-scope'], name);
  assert.deepEqual(read('{ name: test }').errors, ['.name invalid-value']);
  for (const host of ['*', '*.shop.example', 'https://shop.example', 'shop.example/api', 'shop.example:443', '10.0.0.1', '::1', 'localhost', 'app.localhost', 'SHOP.example', 'shop.example.']) {
    assert.deepEqual(read(`{ name: staging, hosts: [ok.shop.example, "${host}"] }`).errors, ['.hosts[1] scope-too-wide'], host);
  }
  for (const hosts of ['', ', hosts: []']) assert.deepEqual(read(`{ name: preview${hosts} }`).errors, ['.hosts missing-hosts']);
  assert.deepEqual(read('{ name: local, host: x }').errors, ['.host unknown-field']);
});

const SCOPE = '.claude/factory/scopes/qa.json';
const withHosts = 'stations:\n  qa:\n    environment: { name: staging, hosts: [staging.shop.example, id.shop.example] }\n';
const bash = { command: 'npm test' };

interface Settings {
  env: Record<string, string>;
  permissions: { deny: string[] };
  sandbox: Record<string, unknown>;
}

test('a plant with hosts has the settings of the station, whose sandbox refuses any other host', async (t) => {
  const p = await sdlcSession(t, GITHUB_KIND, { more: withHosts });
  const settings = JSON.parse(await readFile(join(p.root, SCOPE), 'utf8')) as Settings;
  assert.deepEqual(settings.sandbox, {
    enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: false,
    network: { allowedDomains: ['id.shop.example', 'staging.shop.example'], strictAllowlist: true },
  });
  assert.deepEqual(settings.permissions.deny, ['WebFetch', 'WebSearch', 'PowerShell']);
  const { stations } = JSON.parse(await readFile(join(p.root, '.claude/factory/manifest.json'), 'utf8')) as Manifest;
  assert.deepEqual(stations.qa!.scope, { environment: 'staging', mark: Object.values(settings.env)[0], command: `claude --settings ${SCOPE}` });
  assert.deepEqual(Object.entries(stations).filter(([, s]) => s.scope).map(([id]) => id), ['qa']);
  const text = await readFile(join(p.root, '.claude/skills/factory-qa/SKILL.md'), 'utf8');
  assert.match(text, /Environment: `staging`\. The commands of this session reach only: `id\.shop\.example`, `staging\.shop\.example`/);
});

test('the station with hosts only runs in a session opened with its settings', async (t) => {
  const p = await sdlcSession(t, GITHUB_KIND, { more: withHosts });
  const { env } = JSON.parse(await readFile(join(p.root, SCOPE), 'utf8')) as Settings;
  const start = async (id: string): Promise<string> => {
    p.newSession(id);
    const { out } = await p.hook('pre-tool-use', { hook_event_name: 'UserPromptSubmit', prompt: `/factory-qa ${KEY}`, prompt_id: id });
    return out;
  };
  const hasState = (id: string): boolean => existsSync(join(p.root, '.claude/factory/state', `${id}.json`));

  // Without the settings, by the prompt and by the agent.
  const blocked = JSON.parse(await start('s1')) as { decision: string; reason: string };
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /staging.*claude --settings \.claude\/factory\/scopes\/qa\.json/);
  denied(await p.ask('Skill', { skill: 'factory-qa', args: KEY }), /claude --settings/);
  assert.equal(hasState('s1'), false, 'the station did not start');
  assert.equal((await p.ask('Bash', bash)).decision, '', 'outside the station, nothing changes');
  p.newSession('other');
  await p.say(`/factory-implement ${KEY}`);
  assert.ok(hasState('other'), 'the other stations need no settings');

  // Settings from before the hosts changed.
  p.env.WORKCELL_SCOPE = 'qa:000000000000';
  assert.match(await start('s2'), /"decision":"block"/);

  Object.assign(p.env, env);
  assert.doesNotMatch(await start('s3'), /"decision":"block"/);
  assert.ok(hasState('s3'));
  assert.equal((await p.ask('Bash', bash)).decision, '');

  // A file the session also loads takes a command out of the sandbox, or adds a host.
  const local = '.claude/settings.local.json';
  await writeTree(p.root, { [local]: JSON.stringify({ sandbox: { excludedCommands: ['curl *'] } }) });
  denied(await p.ask('Bash', bash), /settings\.local\.json/);
  await writeTree(p.root, { [local]: JSON.stringify({ sandbox: { network: { allowedDomains: ['x.example'] } } }) });
  assert.equal((await p.ask('Bash', bash)).decision, '', 'the strict list leaves out the hosts of a file of the repository');
  const own = p.env.CLAUDE_CONFIG_DIR!;
  for (const settings of [{ sandbox: { network: { allowedDomains: ['x.example'] } } }, { permissions: { allow: ['Read', 'WebFetch(domain:x.example)'] } }]) {
    await writeTree(own, { 'settings.json': JSON.stringify(settings) });
    denied(await p.ask('Bash', bash), /opens them/);
  }
  await writeTree(own, { 'settings.json': '{ "model": "opus" }' });
  assert.equal((await p.ask('Bash', bash)).decision, '');

  // The conversation goes on in a session without the settings.
  delete p.env.WORKCELL_SCOPE;
  denied(await p.ask('Bash', bash), /claude --settings/);
});

test('local without hosts imposes nothing, and no file is generated', async (t) => {
  const p = await sdlcSession(t, GITHUB_KIND, { more: 'stations:\n  qa:\n    environment: { name: local }\n' });
  assert.equal(existsSync(join(p.root, SCOPE)), false);
  const text = await readFile(join(p.root, '.claude/skills/factory-qa/SKILL.md'), 'utf8');
  assert.match(text, /Environment: `local`\. Test on this computer only/);
  await p.say(`/factory-qa ${KEY}`);
  assert.equal(p.state().station, 'qa');
});
