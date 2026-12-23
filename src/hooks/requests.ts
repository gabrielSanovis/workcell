import { confirmRequests as confirmOnBoard } from '../board/hook-commands.js';
import type { RequestOutcome } from '../board/requests.js';
import type { PersonMessageReason } from '../provider/adapter.js';
import { getHooksProvider } from '../provider/hooks-registry.js';
import { type HookIO, type Loose, message, s } from './common.js';

/** Why the provider did not find the person's message, for the person. */
const REASONS: Record<PersonMessageReason, string> = {
  'path-refused': 'hooks.message.pathRefused',
  missing: 'hooks.message.missing',
  unreadable: 'hooks.message.unreadable',
  'not-found': 'hooks.message.notFound',
  'not-person': 'hooks.message.notPerson',
  'other-session': 'hooks.message.otherSession',
  'unknown-format': 'hooks.message.unknownFormat',
  'line-missing': 'hooks.message.lineMissing',
};

export interface Confirmation {
  outcomes: RequestOutcome[];
  /** Why the board could not be used at all. */
  error?: string;
}

/**
 * Confirms the requests of this hook's session against the conversation, for one item or for all. The
 * reasons come in the factory's language.
 */
export async function confirmRequests(io: HookIO, project: string, manifest: Loose, payload: Loose, item?: string): Promise<Confirmation> {
  const session = s(payload?.session_id);
  const transcript = s(payload?.transcript_path);
  const { personMessage } = getHooksProvider();
  return confirmOnBoard({ session, ...(item === undefined ? {} : { item }) }, project, io.env, (request) => {
    const answer = personMessage({ transcript, session, message: request.message, line: request.line, env: io.env });
    return answer.confirmed ? answer : { confirmed: false, reason: message(manifest, REASONS[answer.reason]) };
  });
}
