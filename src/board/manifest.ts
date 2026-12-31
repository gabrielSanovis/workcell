import type { Locale } from '../i18n/locale.js';
import type { WriteTool } from '../tracker/adapter.js';
import type { ForgeAdapter } from '../tracker/declarative/forge-adapter.js';
import type { Adapters } from '../tracker/registry.js';
import type { ManifestForgeTarget } from './code.js';

/**
 * O `manifest.json` na versão 2 (docs/specs/005-board-local/data-model.md#manifest-manifestversion-2): o
 * que os hooks em PowerShell e o servidor do board leem da fábrica, sem ler YAML nem o preset. O
 * gerador (`generate/manifest.ts`) escreve este formato; o board só lê.
 */

export const MANIFEST_VERSION = 2;

export interface ManifestWriteTool {
  textField?: string;
  jsonContainer?: boolean;
  args: Record<string, unknown>;
  /**
   * The operation's class, only when it is not `external` (spec 008, R9): the hook decides by it and
   * refuses a class it does not know.
   */
  class?: 'local' | 'irreversible';
  /** The operation's approval, only when it is not the class default (`board` for external, `ask` for irreversible). */
  approval?: 'board' | 'ask';
}

/** What a write tool of the adapter is in the manifest: `class` and `approval` only when not the default (spec 008, R9). */
export function manifestWriteTool(write: WriteTool): ManifestWriteTool {
  const { textField, jsonContainer, args, class: cls = 'external', approval } = write;
  const defaultApproval = cls === 'irreversible' ? 'ask' : 'board';
  return {
    ...(textField ? { textField } : {}),
    ...(jsonContainer ? { jsonContainer } : {}),
    args,
    ...(cls === 'external' ? {} : { class: cls }),
    ...(approval && approval !== defaultApproval ? { approval } : {}),
  };
}

/** Um destino externo habilitado (`trackers.<nome>`), com as ferramentas do servidor MCP dele. */
export interface ManifestTarget {
  /** Absent in the file, like before there were forges. */
  kind?: 'tracker';
  type: string;
  displayName: string;
  mcpServer: string;
  mcpUrl?: string;
  project: string;
  /** The `owner/name` repository of a target that has one (GitHub): the hook checks `owner` and `repo` against it. */
  repository?: string;
  /** Another MCP server that reaches this tracker, as a regular expression over its URL or command and arguments. */
  otherServerPattern?: string;
  /** O destino também é lido como origem: a leitura de issue registra o item no board. */
  source: boolean;
  readToolPattern: string;
  /** Ferramenta (nome completo) que lê uma issue: o hook registra cada leitura no board. */
  getIssueTool: string;
  issueUpdatedField: string;
  /** Escrita abstrata do lote → ferramenta (nome completo). Duas escritas podem usar a mesma. */
  ops: Record<string, string>;
  /** Ferramenta (nome completo) → como o hook confere e carimba. */
  writeTools: Record<string, ManifestWriteTool>;
  /** Absent when the target's adapter does not map the transition. */
  transitionTool?: string;
  stampFormat: string;
  /** Estado da fábrica → status no destino. */
  states: Record<string, string>;
  /** Nome real do tipo de issue → estado da fábrica → status, quando o workflow do tipo é outro; vale antes de `states`. */
  statesByType?: Record<string, Record<string, string>>;
  /** Tipo do preset → nome real no destino. */
  issueTypes: Record<string, string>;
  subtaskType: string;
}

/** Where a station with hosts in the plant runs (#92): only in a session that started with its settings file. */
export interface ManifestScope {
  environment: string;
  /** What the provider gives the hooks of that session, and of no other. */
  mark: string;
  /** How the person starts it. */
  command: string;
}

export interface ManifestStation {
  machine: string;
  version: string;
  model: string;
  effort: string;
  produces: string;
  /** Ferramentas de escrita (nome completo) que a máquina pode usar, de todos os destinos. */
  tools: string[];
  inspector: string;
  maxReturns: number;
  /** The routes back that leave this station, only in a plant with a forge; `early` leaves before the delivery. */
  loops?: { name: string; early?: boolean }[];
  scope?: ManifestScope;
}

export interface ManifestBoard {
  server: string;
  dir: string;
  bundle: string;
  /** Versão do formato do armazenamento que esta fábrica grava: um board mais velho é convertido. */
  format: number;
  /** O formato mais novo que este bundle lê e grava: o hook avisa board mais novo que ele. */
  maxFormat?: number;
  /** Colunas do board, na ordem dos estados do preset, com o nome do bloco `local`. */
  columns: { state: string; name: string }[];
}

export interface Manifest {
  manifestVersion: number;
  factory: string;
  /**
   * Idioma da fábrica (`locale` do `factory.yaml`): o board fala nele. Manifest gerado antes da issue
   * #52 não o tem, e o board fica em português (`LEGACY_LOCALE`).
   */
  locale?: Locale;
  board: ManifestBoard;
  targets: Record<string, ManifestTarget | ManifestForgeTarget>;
  stations: Record<string, ManifestStation>;
  /**
   * Not in the file: the preset's adapters the targets use, which `readBoardConfig` reads from their
   * run-time copies (spec 008, R12).
   */
  adapters?: Adapters;
  /** Not in the file, as `adapters`: the adapter of the forge, by its type. */
  forges?: Readonly<Record<string, ForgeAdapter>>;
}

/** The trackers among the targets: every write of the batches before spec 009 goes to them. */
export function trackerTargets(manifest: Pick<Manifest, 'targets'>): Record<string, ManifestTarget> {
  return Object.fromEntries(Object.entries(manifest.targets).flatMap(([name, t]) => (t.kind === 'forge' ? [] : [[name, t]])));
}

/** The plant's forge: zero or one (`single-forge-target`). */
export function forgeTarget(manifest: Pick<Manifest, 'targets'>): { name: string; target: ManifestForgeTarget } | undefined {
  for (const [name, target] of Object.entries(manifest.targets)) if (target.kind === 'forge') return { name, target };
  return undefined;
}

/** O carimbo da estação, sem a pessoa e a origem do aval (contracts/lote.md#carimbo). */
export function stationStamp(factory: string, id: string, station: ManifestStation): string {
  return `fábrica ${factory} · estação ${id} · máquina ${station.machine}@${station.version} · ${station.model} ${station.effort}`;
}
