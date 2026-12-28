import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { fakeGit, tempDir, writeTree } from '../testing/fixtures.js';
import { ACME_KIND, GITHUB_KIND, sdlcPlant } from '../testing/sdlc.js';

/** A plant with a forge goes through the commands a project runs (spec 009), the check for secrets included. */

for (const kind of [GITHUB_KIND, ACME_KIND]) {
  test(`validate, apply and plan --check in a plant with presets/sdlc: ${kind.name}`, async (t) => {
    const { plant, setting } = sdlcPlant(kind);
    const root = await tempDir(t);
    await writeTree(root, plant);
    let said = '';
    const say = (text: string): void => void (said += text);
    const deps = { out: say, err: say, git: fakeGit(setting.pack).git, cacheDir: await tempDir(t), motorVersion: setting.motorVersion };
    for (const command of [['validate'], ['apply'], ['plan', '--check']]) assert.equal(await run([...command, '--dir', root], deps, root), EXIT.ok, said);
    const review = await readFile(join(root, '.claude/skills/factory-review/SKILL.md'), 'utf8');
    assert.match(review, /branch_diff/);
  });
}
