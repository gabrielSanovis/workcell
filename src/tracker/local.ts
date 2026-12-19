import { toHtml } from '../lote/serialize.js';
import type { TargetFormat } from './format.js';

/**
 * O board local (spec 005): guarda o HTML do lote, sem conversão. Não tem ferramentas de escrita de
 * tracker: quem grava nele é o servidor do board. O carimbo fica no histórico do item, não no texto.
 */
export const local: TargetFormat = {
  type: 'local',
  displayName: 'board local',
  renderHtml: (blocks) => ({ text: toHtml(blocks) }),
  keyPattern: '^(?:[a-z][a-z0-9]*-[A-Z][A-Z0-9_]*-\\d+|new-[0-9a-f-]{36})$',
  formatStamp: () => '',
  place: 'column',
};
