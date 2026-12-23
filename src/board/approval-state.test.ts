import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getLocale, setLocale } from '../i18n/locale.js';
import { approvalState } from './approval-state.js';
import type { Approval, Item, LineRequest } from './items.js';
import { approvalNotes, approveLabel, approveLine, canWithdraw, isApproved, revokeLine, waitingLines } from './ui/model.js';
import { boardData, pendingText, pendingWrites, summaryText, toCard, type BoardConfig } from './view.js';

/** How a line still to confirm and an approval without its message show on the board (issue #139). */

const CONFIG: BoardConfig = { factory: 'exemplo', columns: [], targets: [{ name: 'jira', type: 'jira', displayName: 'Jira' }] };
const AT = '2026-11-27T12:00:00.000Z';

const request = (over: Partial<LineRequest> = {}): LineRequest => ({ kind: 'approve', target: 'jira', line: 'the raw line (sha256 a1)', session: 'session-a', message: 'message-a', by: 'Ana', at: AT, ...over });
const synced = (): LineRequest => request({ kind: 'synced' });

const OLD: Approval = { by: 'Ana', at: AT, hashes: ['a1'], used: false };
const VALID: Approval = { ...OLD, session: 'session-b', message: 'message-b', line: 'the raw line (sha256 a1)' };

function item(requests: LineRequest[], approval?: Approval, status: 'to-push' | 'pushed' = 'to-push'): Item {
  const tw = { status, fields: { description: 'A' }, hashes: { description: 'a1' }, ...(approval && { approval }) };
  return { id: 'jira-D-1', keys: { jira: 'D-1' }, requests, writes: [{ at: AT, station: 'refinar', stamp: 's', op: 'update_issue', html: {}, targets: { jira: tw } }] };
}

const state = (i: Item) => approvalState(i, 'jira', i.writes[0]!.targets.jira!);

function inLocale(t: { after: (fn: () => void) => void }, locale: 'en' | 'pt-BR'): void {
  const before = getLocale();
  t.after(() => setLocale(before));
  setLocale(locale);
}

test('state: what each combination of request and approval shows', () => {
  const waiting = [{ kind: 'approve', at: AT }];
  assert.deepEqual(state(item([])), {});
  assert.deepEqual(state(item([request({ target: 'github' })])), {}, 'a request for another target');
  assert.deepEqual(state(item([request()])), { approved: false, waiting, withdrawable: true });
  const earlier = 'a line (sha256 b2)';
  assert.deepEqual(state(item([request({ line: earlier }), request({ kind: 'synced', line: earlier })])), {}, 'lines about an earlier write of the item');
  assert.deepEqual(state(item([], VALID)), { approved: true, withdrawable: true });
  assert.deepEqual(state(item([], { ...VALID, used: true })), {});
  assert.deepEqual(state(item([], OLD)), { approved: false, noMessageRecord: true, withdrawable: true });
  assert.deepEqual(state(item([request()], OLD)), { approved: false, waiting, withdrawable: true }, 'the new line replaces the old approval');
  assert.deepEqual(state(item([request()], { ...VALID, used: true })), { approved: false, waiting, withdrawable: true });
});

test('state: a request left by another conversation does not hide the approval; of two, the newest shows', () => {
  assert.deepEqual(state(item([request()], VALID)), { approved: true, withdrawable: true });
  const later = '2026-11-28T12:00:00.000Z';
  assert.deepEqual(state(item([request({ at: later }), request({ session: 'session-c' })])).waiting, [{ kind: 'approve', at: later }]);
});

test('sync by hand: it shows as its own kind, is not approved meanwhile and has nothing to withdraw', (t) => {
  inLocale(t, 'pt-BR');
  const card = toCard(item([synced()]), true);
  assert.deepEqual(waitingLines(card, 'jira'), [{ kind: 'synced', at: AT }]);
  assert.equal(canWithdraw(card, 'jira'), false);
  assert.equal(approveLabel(card, 'jira', 'Jira'), 'Aprovar para Jira');
  assert.match(approvalNotes(card, 'jira').join(), /^Sincronização à mão informada em .* a confirmar: a escrita continua aberta/);
  assert.doesNotMatch(approvalNotes(card, 'jira').join(), /retire o aval/);
  assert.match(pendingText(pendingWrites([item([synced()])])), /Não suba uma escrita com sincronização à mão a confirmar/);

  const both = toCard(item([synced()], VALID), true);
  assert.deepEqual([isApproved(both, 'jira'), canWithdraw(both, 'jira')], [false, true], 'the approval can still be withdrawn');
});

test('screen: while the line waits, it can be withdrawn or sent again; once approved, as before', (t) => {
  inLocale(t, 'pt-BR');
  const card = toCard(item([request()]), true);
  assert.deepEqual([isApproved(card, 'jira'), canWithdraw(card, 'jira'), approveLabel(card, 'jira', 'Jira')], [false, true, 'Aprovar de novo para Jira']);
  assert.match(approveLine(card, 'jira')!, /^Aprovo subir /);
  assert.equal(revokeLine(card, 'jira'), 'Retiro o aval de jira-D-1 para jira');
  assert.match(approvalNotes(card, 'jira')[0]!, /^Linha de aval enviada em 27\/11\/2026 \d\d:\d\d, a confirmar/);
  assert.equal(waitingLines(toCard(item([request()])), 'jira').length, 1, 'the card shows it without the detail');

  const approved = toCard(item([], VALID), true);
  assert.deepEqual([isApproved(approved, 'jira'), canWithdraw(approved, 'jira'), approveLabel(approved, 'jira', 'Jira'), approvalNotes(approved, 'jira')], [true, true, 'Aprovar para Jira', []]);

  const old = toCard(item([], OLD), true);
  assert.deepEqual([isApproved(old, 'jira'), canWithdraw(old, 'jira')], [false, true]);
  assert.match(approvalNotes(old, 'jira').join(), /não diz que mensagem o deu .*envie a linha de novo/);
});

test('a write that already reached the target waits for nothing', () => {
  const card = toCard(item([request()], VALID, 'pushed'), true);
  assert.deepEqual(card.writes[0]!.targets.jira, { status: 'pushed', fields: { description: 'A' }, hashes: ['a1'] });
});

const TEXT = {
  'pt-BR': {
    count: /- Jira \(jira\): a subir: 1, aval a confirmar: 1/,
    write: /jira a subir \(aval a confirmar\)\n- jira: Linha de aval enviada em 2026-11-27T12:00:00\.000Z, a confirmar: ela ainda não vale\./,
    way: /Para seguir em outra conversa, envie a linha de novo lá, ou retire o aval\./,
    rule: /não diga que a escrita está aprovada.*você não pode aprovar nem confirmar/,
    old: /jira a subir \(aval sem a mensagem que o deu, não vale\)/,
    approved: /jira a subir \(com aval do board\)/,
    label: 'Aprovar de novo para Jira',
  },
  en: {
    count: /- Jira \(jira\): to push: 1, approval to be confirmed: 1/,
    write: /jira to push \(approval to be confirmed\)\n- jira: Approval line sent on 2026-11-27T12:00:00\.000Z, still to be confirmed: it does not count yet\./,
    way: /To go on from another conversation, send the line again there, or withdraw the approval\./,
    rule: /do not say the write is approved.*you cannot approve or confirm/,
    old: /jira to push \(approval without its message, does not count\)/,
    approved: /jira to push \(with board approval\)/,
    label: 'Approve again for Jira',
  },
};

for (const locale of ['pt-BR', 'en'] as const) {
  test(`texts, ${locale}: the summary and pending say the line is not an approval, and how to go on`, (t) => {
    inLocale(t, locale);
    const text = TEXT[locale];
    const summary = (i: Item) => summaryText(boardData(CONFIG, [i], { item: 'jira-D-1' }));
    const waiting = summary(item([request()]));
    for (const part of [text.count, text.write, text.way, text.rule]) assert.match(waiting, part);
    assert.match(summary(item([], OLD)), text.old);
    assert.match(summary(item([], VALID)), text.approved);
    assert.doesNotMatch(summary(item([], VALID)), text.rule);
    assert.equal(approveLabel(toCard(item([request()])), 'jira', 'Jira'), text.label);

    const pending = pendingText(pendingWrites([item([request()])]));
    for (const part of [text.way, text.rule, /"approved": false/]) assert.match(pending, part);
    for (const out of [waiting, pending, JSON.stringify(boardData(CONFIG, [item([request()])], { item: 'jira-D-1' }))]) {
      assert.doesNotMatch(out, /session-a|message-a|the raw line/);
    }
  });
}
