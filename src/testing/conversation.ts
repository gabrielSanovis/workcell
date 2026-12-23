import { appendFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { HookName } from '../hooks/main.js';
import { tempDir } from './fixtures.js';
import { type HookRun, runHook } from './hooks.js';

/**
 * A Claude Code session of a test project: the hooks run with the input the provider gives them, and the
 * transcript is a file in a temporary conversations folder, with the field layout of the real ones (see
 * claude-code-transcript.test.ts). As in the real order, the person's message goes into the transcript
 * after the submit hook has run.
 */

type Entry = Record<string, unknown>;

export interface Sent {
  /** The submit hook. */
  run: HookRun;
  /** The message's identifier: `prompt_id` in the hook, `promptId` in the transcript. */
  message: string;
}

export interface Conversation {
  session: string;
  transcript: string;
  /** The environment of every hook of the session. */
  env: Record<string, string>;
  /** Runs a hook with the session's fields in its input. */
  hook: (name: HookName, input: Entry) => HookRun;
  /** PreToolUse for a tool. */
  use: (tool_name: string, tool_input: unknown) => HookRun;
  /** Only the submit hook, as someone who calls it by hand: the transcript does not get the message. */
  submit: (prompt: string, message?: string) => Sent;
  /** Puts the person's message in the transcript. */
  arrive: (prompt: string, message: string) => void;
  /** The person sends a message: the submit hook, then the message in the transcript. */
  say: (prompt: string, message?: string) => Sent;
  /** Appends entries to the transcript; a string goes as it is, for a damaged line. */
  write: (...entries: (Entry | string)[]) => void;
  /** An entry of the desktop app, written by the person unless `fields` says otherwise. */
  entry: (content: unknown, message: string, fields?: Entry) => Entry;
}

/** Entries that repeat a text but were not written by the person, all with the message's identifier. */
export function notByThePerson(chat: Conversation, text: string, message: string): Record<string, Entry> {
  const noOrigin = { origin: undefined, turnOrigin: undefined, promptSource: undefined };
  const block = [{ type: 'text', text }];
  return {
    model: { ...chat.entry(text, message, noOrigin), type: 'assistant', message: { role: 'assistant', content: block } },
    tool: chat.entry([{ type: 'tool_result', tool_use_id: 'toolu_example', content: text }], message, { ...noOrigin, toolUseResult: { stdout: text, stderr: '' }, sourceToolAssistantUUID: randomUUID() }),
    subagent: chat.entry(text, message, { ...noOrigin, isSidechain: true, agentId: 'a1' }),
    skill: chat.entry(block, message, { ...noOrigin, isMeta: true, invokedSkill: 'example', sourceToolUseID: 'toolu_example' }),
  };
}

/** `config` puts the session in the conversations folder of another one, and `project` in another project of it. */
export async function conversation(
  t: Parameters<typeof tempDir>[0],
  root: string,
  projectEnv: Record<string, string>,
  session: string = randomUUID(),
  place: { config?: string; project?: string } = {},
): Promise<Conversation> {
  const config = place.config ?? (await tempDir(t));
  const transcript = join(config, 'projects', place.project ?? 'C--work-example', `${session}.jsonl`);
  const env = { ...projectEnv, CLAUDE_CONFIG_DIR: config };

  const hook: Conversation['hook'] = (name, input) => runHook(root, name, { session_id: session, transcript_path: transcript, cwd: root, ...input }, env);
  const entry: Conversation['entry'] = (content, message, fields = {}) => ({
    parentUuid: null,
    isSidechain: false,
    userType: 'external',
    cwd: root,
    sessionId: session,
    version: '2.1.355',
    gitBranch: 'main',
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
    type: 'user',
    promptId: message,
    message: { role: 'user', content },
    entrypoint: 'claude-desktop',
    origin: { kind: 'human' },
    promptSource: 'sdk',
    permissionMode: 'default',
    turnOrigin: 'human',
    turnPromptId: message,
    ...fields,
  });
  const write: Conversation['write'] = (...entries) => {
    mkdirSync(dirname(transcript), { recursive: true });
    appendFileSync(transcript, entries.map((e) => `${typeof e === 'string' ? e : JSON.stringify(e)}\n`).join(''));
  };
  const submit: Conversation['submit'] = (prompt, message = randomUUID()) => ({ run: hook('pre-tool-use', { hook_event_name: 'UserPromptSubmit', prompt, prompt_id: message }), message });
  const arrive: Conversation['arrive'] = (prompt, message) => write(entry(prompt, message));

  return {
    session,
    transcript,
    env,
    hook,
    use: (tool_name, tool_input) => hook('pre-tool-use', { hook_event_name: 'PreToolUse', tool_name, tool_input }),
    submit,
    arrive,
    say: (prompt, message) => {
      const sent = submit(prompt, message);
      arrive(prompt, sent.message);
      return sent;
    },
    write,
    entry,
  };
}
