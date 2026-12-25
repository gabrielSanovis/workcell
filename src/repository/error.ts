import { type RepoMessageKey, tRepo } from '../i18n/repository.js';
import type { Params } from '../i18n/locale.js';

/** A refusal of `factory-repo`, with the key of its message (spec 009, contracts/repository-server.md#refusals). */
export class RepoError extends Error {
  constructor(
    readonly key: RepoMessageKey,
    params: Params = {},
  ) {
    super(tRepo(key, params));
  }
}
