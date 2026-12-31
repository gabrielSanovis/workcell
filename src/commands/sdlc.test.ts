import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { fakeGit, presetSdlcDir, tempDir, writeTree } from '../testing/fixtures.js';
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
    const handoff = await readFile(join(root, '.claude/skills/factory-handoff/SKILL.md'), 'utf8');
    assert.match(handoff, /<write op="update_pull_request" issue="SHOP-123" commit="\[full hash\]">/);
    assert.match(handoff, /`pr-description` is the part of this station in the text of the pull request: `update_pull_request`\n {2}writes it\. It is delivered when/);
    assert.match(handoff, /qaBrief = pull request/);
    assert.doesNotMatch(handoff, /factory-repo__commit|undefined/);
    // A machine with a skill for each step, which come from the preset.
    const qa = await readFile(join(root, '.claude/skills/factory-qa/SKILL.md'), 'utf8');
    assert.match(qa, /in this order: `\.claude\/skills\/qa-plan\/SKILL\.md`, `\.claude\/skills\/qa-run\/SKILL\.md`, `\.claude\/skills\/qa-evidence\/SKILL\.md`/);
    assert.match(qa, /`qa-report` is a comment of the pull request: `pull_request_comment` delivers it/);
    assert.match(qa, /<write op="pull_request_comment" issue="SHOP-123" commit="\[full hash\]">/);
    assert.doesNotMatch(qa, /undefined|Environment:/);
    for (const name of ['qa-plan', 'qa-run', 'qa-evidence']) {
      const own = await readFile(join(presetSdlcDir(), 'skills', name, 'SKILL.md'));
      assert.deepEqual(await readFile(join(root, '.claude/skills', name, 'SKILL.md')), own);
    }
    // A machine with no skill: its text is all there is to follow.
    const merge = await readFile(join(root, '.claude/skills/factory-merge/SKILL.md'), 'utf8');
    assert.match(merge, /Work as the text about the machine says\.[^]*Checks and reports, and has no opinion/);
    assert.match(merge, /<write op="merge" issue="SHOP-123" commit="\[full hash\]" \/>/);
    assert.match(merge, /`merged` is the merged pull request: `merge` delivers it/);
    assert.doesNotMatch(merge, /undefined|skills\/\/SKILL|branch, commit/);
  });
}
