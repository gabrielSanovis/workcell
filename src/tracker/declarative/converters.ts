import type { Block } from '../../lote/html.js';
import type { Rendered } from '../format.js';
import { githubMarkdown } from '../github-markdown.js';
import { jiraMarkdown, jiraPlainWiki } from '../jira-markdown.js';

/**
 * The converters an adapter can name (spec 008, R4): the batch's restricted HTML to the target's
 * markup. They stay engine code, because the hook compares each call with their output: a converter is
 * part of the guard. A target with a new markup needs a new converter here.
 */
export const CONVERTERS: Readonly<Record<string, (blocks: Block[]) => Rendered>> = {
  'jira-markdown': jiraMarkdown,
  'jira-wiki': jiraPlainWiki,
  'github-markdown': githubMarkdown,
};
