import { miniPreset } from './fixtures.js';

/**
 * A tracker the engine does not know, brought by the preset (spec 008, SC-003): other tool names, other
 * argument names, another word for the place of a product, and only the writes the mini preset's
 * stations do.
 */
export const ACME_ADAPTER = `adapterSchema: 1
type: acme
kind: tracker
displayName: Acme
place: stage
keyPattern: '^[A-Z][A-Z0-9_]*-\\d+$'
server:
  keyHeader: Authorization
  keyScheme: Bearer
  urlQuery: { toolsets: [issues] }
text:
  converter: github-markdown
  stamp: "\\n\\n[{stamp}]"
  format: Acme Markdown
operations:
  update_issue:
    tool: acme_edit_card
    class: external
    textField: body
    args: { card: issueKey, title: content, body: content, tags: contentList }
    call: { card: '{key:issue}', title: '{field:summary}', body: '{field:description}', tags: '{field:labels}' }
  create_subtask:
    tool: acme_new_card
    class: external
    textField: body
    args: { board: projectKey, parent: issueKey, kind: free, title: content, body: content, tags: contentList }
    call: { board: '{project}', parent: '{key:parent}', kind: '{subtaskType}', title: '{field:summary}', body: '{field:description}', tags: '{field:labels}' }
  link_issues:
    tool: acme_link_cards
    class: external
    args: { blocker: issueKey, blocked: issueKey }
    refuse:
      - { when: { attr: type, notIn: [Blocks] }, message: onlyBlocks }
      - { when: { field: comment }, message: noLinkComment }
    call: { blocker: '{key:from}', blocked: '{key:to}' }
  transition_issue:
    tool: acme_move_card
    class: external
    args: { card: issueKey, stage: free }
    refuse:
      - { when: { field: comment }, message: noMoveComment }
    call: { card: '{key:issue}', stage: '{status:state}' }
reads:
  tools: [acme_get_card, acme_find_cards]
  issue:
    tool: acme_get_card
    updatedField: changedAt
    fields:
      key: [[id], { arg: card }]
      summary: [[title]]
      status: [[stage]]
      type: [[kind]]
      description: [[body]]
      updated: [['{updatedField}']]
  transitions: { tool: acme_list_stages }
  listSubtasks: { tool: acme_find_cards, how: children }
  askedKey: { arg: card }
createdKey:
  patterns: ['"id"\\s*:\\s*"({project}-\\d+)"']
messages:
  onlyBlocks: { en: 'Acme only links with Blocks, not {attr:type}', pt-BR: 'o Acme só liga com Blocks, não {attr:type}' }
  noLinkComment: { en: a link takes no comment, pt-BR: uma ligação não leva comentário }
  noMoveComment: { en: a move takes no comment, pt-BR: uma mudança de etapa não leva comentário }
  children: { en: 'search with parent:<KEY>', pt-BR: 'busque com parent:<CHAVE>' }
doc:
  rows: { states: '| {state} | {status} |', issueTypes: '- {type}', tags: '<{tag}>' }
`;

const DOC = `{generatedMd}

# Acme

Board {project}, on the MCP server {mcpServer}. Read a card with {tool:acme_get_card}.

{issueTypes}

{states}

Subtask: {subtaskType}. Decision: {decisionType}. Tags: {tags}
`;

/** The adapter's folder, as files of a preset. */
export function acmeFiles(adapter = ACME_ADAPTER): Record<string, string> {
  return { 'adapters/acme/adapter.yaml': adapter, 'adapters/acme/doc.en.md': DOC, 'adapters/acme/doc.pt-BR.md': DOC.replace('Read a card with', 'Leia um card com') };
}

/** The mini preset with the Acme adapter in it. */
export function acmePreset(adapter = ACME_ADAPTER, overrides: Record<string, string> = {}): Record<string, string> {
  return { ...miniPreset(), ...acmeFiles(adapter), ...overrides };
}

export const ACME_CONFIG = `schemaVersion: 4
name: exemplo
locale: en
preset:
  uses: ./factory/preset
targets:
  acme:
    mcpServer: acme-mcp
    mcpUrl: https://example.invalid/mcp?toolsets=issues
    project: DEMO
    keyEnv: ACME_MCP_KEY
    approval: ask
origins:
  acme: { target: acme, trigger: manual }
products:
  refined:
    lives:
      acme: { stage: Refined }
  ready:
    lives:
      acme: { stage: Ready }
`;

/** A project whose only external target is the preset's Acme tracker. */
export function acmeProject(config = ACME_CONFIG, preset = acmePreset()): Record<string, string> {
  return { 'factory/factory.yaml': config, ...Object.fromEntries(Object.entries(preset).map(([path, text]) => [`factory/preset/${path}`, text])) };
}
