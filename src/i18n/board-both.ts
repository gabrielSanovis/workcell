import { translator } from './locale.js';

/**
 * What the board's server and its screen both say: the names of the statuses, the state of an approval and
 * the empty board. Apart from `board-ui.ts`, so that the server does not carry the texts of the screen.
 */
export const en = {
  'boardUi.status.to-push': 'to push',
  'boardUi.status.pending': 'pending',
  'boardUi.status.pushed': 'sent',
  'boardUi.status.synced-manually': 'synced by hand',
  'boardUi.empty':
    'The board of the factory {factory} is empty. An item reaches the board when a station reads an issue at the source (for example, /factory-refinar with the issue key) and when it records a batch approved by inspection. The board is local: it does not query Jira.',
  'boardUi.approved': 'with board approval',
  'boardUi.waitingApprove': 'approval to be confirmed',
  'boardUi.waitingSynced': 'sync by hand to be confirmed',
  'boardUi.waitingApproveNote':
    'Approval line sent on {at}, still to be confirmed: it does not count yet. The factory confirms it when the conversation it was sent in goes on (end of the turn, next message or next write). To go on from another conversation, send the line again there, or withdraw the approval.',
  'boardUi.waitingSyncedNote':
    'Sync by hand reported on {at}, still to be confirmed: the write stays open. The factory confirms it when the conversation it was sent in goes on (end of the turn, next message or next write). To go on from another conversation, send the line again there.',
  'boardUi.noMessageRecord': 'approval without its message, does not count',
  'boardUi.noMessageRecordNote':
    'There is an approval that does not say which message gave it (it is from before the factory update), so it does not count. To approve, send the line again in the conversation; it can also be withdrawn.',
} as const satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'boardUi.status.to-push': 'a subir',
  'boardUi.status.pending': 'pendente',
  'boardUi.status.pushed': 'enviado',
  'boardUi.status.synced-manually': 'sincronizado à mão',
  'boardUi.empty':
    'O board da fábrica {factory} está vazio. Um item chega ao board quando uma estação lê uma issue na origem (por exemplo, /factory-refinar com a chave da issue) e quando grava um lote aprovado pela inspeção. O board é local: ele não consulta o Jira.',
  'boardUi.approved': 'com aval do board',
  'boardUi.waitingApprove': 'aval a confirmar',
  'boardUi.waitingSynced': 'sincronização à mão a confirmar',
  'boardUi.waitingApproveNote':
    'Linha de aval enviada em {at}, a confirmar: ela ainda não vale. A fábrica a confirma quando a conversa em que ela foi enviada continuar (fim do turno, próxima mensagem ou próxima escrita). Para seguir em outra conversa, envie a linha de novo lá, ou retire o aval.',
  'boardUi.waitingSyncedNote':
    'Sincronização à mão informada em {at}, a confirmar: a escrita continua aberta. A fábrica a confirma quando a conversa em que ela foi enviada continuar (fim do turno, próxima mensagem ou próxima escrita). Para seguir em outra conversa, envie a linha de novo lá.',
  'boardUi.noMessageRecord': 'aval sem a mensagem que o deu, não vale',
  'boardUi.noMessageRecordNote':
    'Há um aval que não diz que mensagem o deu (é de antes da atualização da fábrica), por isso não vale. Para aprovar, envie a linha de novo na conversa; também dá para retirá-lo.',
};

/** The `t` of this area only. */
export const tBoardBoth = /* @__PURE__ */ translator(en, ptBR);
