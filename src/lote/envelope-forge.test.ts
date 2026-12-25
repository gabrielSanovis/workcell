import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setLocale } from '../i18n/locale.js';
import { BrokenBlock, splitBlock, stampBlock, withBlock } from './blocks.js';
import { parseLote } from './envelope.js';

setLocale('en');

/** The writes of a forge in the batch (spec 009, contracts/board.md#the-batch). */

const SHA = '4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c';
const parse = (text: string) => parseLote(text, { forge: true });
const review = (inside: string): string => `<write op="submit_review" issue="DEMO-1" commit="${SHA}"><field name="comment"><p>Read.</p></field>${inside}</write>`;
const finding = (attrs: string, fields = '<field name="summary">T</field><field name="comment"><p>C</p></field>'): string => `<finding ${attrs}>${fields}</finding>`;

test('a review with its findings, and an answer to a comment', () => {
  const answer = '<write op="reply_review_comment" issue="DEMO-1" to="47"><field name="comment"><p>Ok</p></field></write>';
  const { writes } = parse(review(finding('id="f1" severity="high" path="src/a.ts" line="42" start-line="40" side="old"') + finding('id="f2" severity="low"')) + answer);
  const places = writes[0]!.findings!.map(({ fields, ...at }) => {
    assert.deepEqual(fields.map((f) => f.name), ['summary', 'comment']);
    return at;
  });
  assert.deepEqual(places, [{ id: 'f1', severity: 'high', path: 'src/a.ts', line: 42, startLine: 40, side: 'old' }, { id: 'f2', severity: 'low' }]);
  assert.deepEqual([writes[0]!.fields.length, writes[1]!.attrs.to], [1, '47']);
});

test('without a forge in the plant, its operations do not exist', () => {
  assert.throws(() => parseLote(review('')), /op="submit_review" does not exist/);
});

test('what a review does not take is refused', () => {
  const bad: [string, RegExp][] = [
    [finding('id="F1" severity="high"'), /id="F1"/],
    [finding('id="f1" severity="huge"'), /severity="huge"/],
    [finding('id="f1"'), /severity/],
    ...['/etc/a', '../a', 'a/../b', 'C:/a', 'a\\b', 'a//b'].map((path): [string, RegExp] => [finding(`id="f1" severity="low" path="${path}" line="1"`), /path=/]),
    [finding('id="f1" severity="low" line="3"'), /line="3"/],
    [finding('id="f1" severity="low" path="a" line="0"'), /line="0"/],
    [finding('id="f1" severity="low" path="a" line="3" start-line="4"'), /start-line="4"/],
    [finding('id="f1" severity="low" path="a" line="3" side="left"'), /side="left"/],
    [finding('id="f1" severity="low" color="red"'), /<finding>/],
    [finding('id="f1" severity="low"').repeat(2), /f1 is twice/],
    [finding('id="f1" severity="low"', '<field name="summary">T</field>'), /comment/],
  ];
  for (const [inside, message] of bad) assert.throws(() => parse(review(inside)), message, inside);
  assert.throws(() => parse(`<write op="merge" issue="DEMO-1" commit="${SHA}">${finding('id="f1" severity="low"')}</write>`));
});

test('the commit is a whole hash, the same in the batch, and git has no write', () => {
  const merge = (commit: string): string => `<write op="merge" issue="DEMO-1" commit="${commit}"></write>`;
  for (const commit of ['4f1c0a9', SHA.toUpperCase(), 'main']) assert.throws(() => parse(merge(commit)), /must be the full hash/);
  assert.throws(() => parse(merge(SHA) + merge(SHA.replace('4', '5'))), /name the same commit/);
  for (const op of ['start_branch', 'commit', 'push_branch']) assert.throws(() => parse(`<write op="${op}" issue="DEMO-1" />`), new RegExp(`calls the tool ${op} itself`));
});

test('the stamp goes inside the block of the station, and nothing else moves', () => {
  const body = withBlock(withBlock('Mine.', 'implement', 'Text.'), 'review', 'Other.');
  const stamped = stampBlock(body, 'implement', '\n\n----\n_stamp_');
  assert.equal(stamped, body.replace('Text.\n', 'Text.\n\n----\n_stamp_\n'));
  assert.equal(splitBlock(stamped, 'implement')!.before, 'Mine.\n\n');
  assert.equal(splitBlock(body, 'finish'), undefined);
  assert.equal(splitBlock('<!-- workcell:implement:begin -->', 'implement'), undefined);
  assert.throws(() => stampBlock('Mine.', 'implement', 's'), BrokenBlock);
});
