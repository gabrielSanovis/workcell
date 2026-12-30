import { acmeFiles } from './acme.js';

/**
 * A forge the engine does not know (spec 009, SC-007): it speaks of changes, has other names for the tools
 * and the arguments, names the repository in one argument, and publishes a review in a single call.
 */
export const ACME_FORGE = `adapterSchema: 1
type: acme-forge
kind: forge
displayName: Acme Forge
place: pullRequest
server:
  requiredKeys: [repository, base]
remotes:
  - 'https://forge\\.acme\\.example/(.+?)(?:\\.git)?'
  - 'git@forge\\.acme\\.example:(.+?)(?:\\.git)?'
shell:
  program: acme
  reads: [change view, change diff]
pipelines: [".acme/**"]
ci: [".acme/builds/**"]
denied: [set_auto_merge]
text:
  converter: github-markdown
  stamp: "\\n\\n[{stamp}]"
  format: Acme Markdown
operations:
  open_pull_request:
    tool: new_change
    class: external
    textField: text
    args: { project_owner: repoOwner, project_name: repoName, name: content, text: block, from: itemBranch, into: baseBranch, is_draft: { oneOf: ["true", "false"] } }
    call: { project_owner: "{repository.owner}", project_name: "{repository.name}", name: "{field:summary}", text: "{block:description}", from: "{branch}", into: "{base}", is_draft: "{draft}" }
  update_pull_request:
    tool: set_change_text
    class: external
    textField: text
    args: { project_owner: repoOwner, project_name: repoName, change: pullNumber, text: block }
    call: { project_owner: "{repository.owner}", project_name: "{repository.name}", change: "{pullRequest}", text: "{block:description}" }
  submit_review:
    tool: post_review
    class: external
    textField: summary
    sides: { new: after, old: before }
    args:
      project_owner: repoOwner
      project_name: repoName
      change: pullNumber
      commit: commit
      summary: content
      verdict: { oneOf: [none] }
      notes: { list: { file: diffPath, last: diffLine, first: diffLine, side: { oneOf: [after, before] }, text: content } }
    call: { project_owner: "{repository.owner}", project_name: "{repository.name}", change: "{pullRequest}", commit: "{commit}", summary: "{review}", verdict: none, notes: "{findings}" }
    finding: { file: "{path}", last: "{line}", first: "{startLine}", side: "{side}", text: "{finding}" }
reads:
  tools: [get_change]
  pullRequest:
    tool: get_change
    sameRepository: true
    updatedField: updated
    fields:
      number: [[id]]
      url: [[web_url]]
      title: [[title]]
      body: [[body]]
      state: [{ map: [state], values: { opened: open, closed: closed, merged: merged } }]
      draft: [[is_draft]]
      headBranch: [[source, branch]]
      headSha: [[source, sha]]
      base: [[target, branch]]
      updated: [["{updatedField}"]]
  checks:
    tool: get_change_builds
    sameRepository: true
    list: [builds]
    total: [count]
    fields: { name: [[name]], sha: [[sha]], state: [{ map: [status], values: { ok: passing, failed: failing }, else: pending }] }
  reviews:
    tool: get_change_reviews
    sameRepository: true
    list: []
    fields: { id: [[id]], url: [[link]], author: [[user, name]], sha: [[commit]], body: [[text]] }
createdKey:
  patterns: ['"id"\\s*:\\s*(\\d+)']
  format: "{repository}#{1}"
`;

const SHA = '4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c';
const input = { repository: 'example-org/app', change: 57 };

export const ACME_FORGE_EXAMPLES: Record<string, unknown> = {
  remotes: ['https://forge.acme.example/example-org/app', 'https://forge.acme.example/example-org/app.git', 'git@forge.acme.example:example-org/app.git'],
  pullRequest: { input, response: { id: 57, web_url: 'https://forge.acme.example/c/57', title: 'T', body: 'Text of a person.', state: 'opened', is_draft: false, source: { branch: 'factory/demo-101', sha: SHA }, target: { branch: 'main' }, updated: '2026-12-23T14:11:02Z' } },
  checks: { input, response: { count: 1, builds: [{ name: 'test', sha: SHA, status: 'ok' }] } },
  'checks.partial': { input, response: { count: 3, builds: [{ name: 'test', sha: SHA, status: 'ok' }] } },
  reviews: { input, response: [{ id: 'r1', link: 'https://forge.acme.example/r/1', user: { name: 'ana' }, commit: SHA, text: 'Read.' }] },
};

/** The same forge with answers in the thread of a comment, which the preset `sdlc` uses. */
export const ACME_FORGE_ANSWERS = ACME_FORGE.replace(
  'reads:\n',
  `  reply_review_comment:
    tool: answer_note
    class: external
    textField: text
    args: { project_owner: repoOwner, project_name: repoName, change: pullNumber, note: reviewComment, text: content }
    call: { project_owner: "{repository.owner}", project_name: "{repository.name}", change: "{pullRequest}", note: "{to}", text: "{field:comment}" }
  pull_request_comment:
    tool: say_in_change
    class: external
    textField: text
    args: { project_owner: repoOwner, project_name: repoName, change: pullNumber, text: content }
    call: { project_owner: "{repository.owner}", project_name: "{repository.name}", change: "{pullRequest}", text: "{field:comment}" }
  merge:
    tool: merge_change
    class: irreversible
    args: { project_owner: repoOwner, project_name: repoName, change: pullNumber, commit: commit }
    call: { project_owner: "{repository.owner}", project_name: "{repository.name}", change: "{pullRequest}", commit: "{commit}" }
reads:
`,
).replace(
  'createdKey:\n',
  `  threads:
    tool: get_change_notes
    sameRepository: true
    list: [notes]
    total: [count]
    fields: { comment: [[id]], url: [[link]], path: [[file]], line: [[line]], author: [[by]], body: [[text]] }
createdKey:
`,
);
export const ACME_FORGE_ANSWERS_EXAMPLES: Record<string, unknown> = {
  ...ACME_FORGE_EXAMPLES,
  threads: { input, response: { count: 1, notes: [{ id: 47, link: 'https://forge.acme.example/n/47', file: 'src/login.ts', line: 42, by: 'ana', text: 'Look here.' }] } },
};

const DOC = `{generatedMd}
# Acme Forge

{repository}, base {base}, branch {branch}. Servers {mcpServer} and {gitServer}. Read with {tool:get_change}.
`;

/** The forge's folder, as files of a preset. */
export function acmeForgeFiles(adapter = ACME_FORGE, examples = ACME_FORGE_EXAMPLES): Record<string, string> {
  const dir = 'adapters/acme-forge';
  return {
    [`${dir}/adapter.yaml`]: adapter,
    [`${dir}/doc.en.md`]: DOC,
    ...Object.fromEntries(Object.entries(examples).map(([name, value]) => [`${dir}/examples/${name}.json`, JSON.stringify(value)])),
  };
}

export const ACME_FORGE_DOC = { en: DOC };

/** A preset with the Acme tracker and the Acme forge. */
export const bothAcme = (): Record<string, string> => ({ ...acmeFiles(), ...acmeForgeFiles() });
