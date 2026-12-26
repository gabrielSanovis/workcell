import { t } from '../i18n/index.js';
import { looksLikeSecret, type Reader } from './check.js';

/**
 * Destinos das escritas (docs/specs/005-board-local/contracts/configuracao.md): na `schemaVersion` 2, um
 * bloco por destino em `trackers.<nome>`; na 1, o `tracker:` único vira o mesmo modelo, com o board
 * local padrão (Princípio VIII: a 1 continua aceita até a próxima MAJOR).
 */

/** What every external target has, of a tracker or of a forge: its MCP server, the key and the approval. */
export interface Wiring {
  /** Nesta versão, destino externo sempre pede aval (FR-031). */
  approval: 'ask';
  mcpServer: string;
  mcpUrl?: string;
  /** Variável de ambiente com a chave do servidor MCP do destino (nunca o valor). */
  keyEnv?: string;
  /** Cabeçalho em que a chave vai no servidor MCP gerenciado (`mcpUrl`). */
  keyHeader?: string;
  /** Onde o bloco está no `factory.yaml`, para os erros apontarem o campo certo. */
  path: string;
}

export interface ExternalTarget extends Wiring {
  name: string;
  type: string;
  enabled: boolean;
  /** As issues deste destino também são lidas como origem. */
  source: boolean;
  project: string;
  issueTypes?: Record<string, string>;
  states: Record<string, string>;
  /**
   * Tipo do preset → estado da fábrica → status, para os tipos cujo workflow tem outros status
   * (ex.: um tipo `Incident` com workflow próprio). Vale antes de `states` para as issues desse tipo.
   */
  statesByType?: Record<string, Record<string, string>>;
  /** The `owner/name` repository of a target that has one (GitHub). */
  repository?: string;
  /** Places read before the adapter is known, checked once the preset is loaded (`schemaVersion` 4 with a preset adapter). */
  places?: PendingPlace[];
}

/** A product's place in a target whose word (`status`, `label`) only the preset's adapter tells (spec 008, "Load order"). */
export interface PendingPlace {
  product: string;
  field: string;
  /** The words the plant used, besides `byType`. */
  keys: string[];
  /** Neither a place nor one by type. */
  empty: boolean;
}

/** O cabeçalho da chave quando o destino não diz outro (o do Azure API Management). */
export const DEFAULT_KEY_HEADER = 'Ocp-Apim-Subscription-Key';

export interface LocalTarget {
  /** Estado da fábrica → nome da coluna; sem tradução, a coluna tem o nome do estado. */
  states: Record<string, string>;
}

export interface Targets {
  trackers: Record<string, ExternalTarget>;
  local: LocalTarget;
  /** O destino externo habilitado: nesta versão há exatamente um, e ele é a origem das estações. */
  tracker: ExternalTarget;
}

export const LOCAL = 'local';
const TARGET_NAME = /^[a-z][a-z0-9-]*$/;
const V1_KEYS = ['type', 'mcpServer', 'mcpUrl', 'project', 'issueTypes', 'states'];
const V2_KEYS = ['type', 'mcpServer', 'mcpUrl', 'keyEnv', 'keyHeader', 'project', 'repository', 'issueTypes', 'states', 'statesByType', 'approval', 'enabled', 'source'];
/** What moved out of a target block in `schemaVersion` 4: the states to `products`, `source` to `origins` (spec 007 R3). */
const MOVED_IN_V4 = ['states', 'statesByType', 'source'];

/**
 * How the targets block is written: `trackers` with the states inside (`schemaVersion` 2 and 3) or
 * `targets` without them (4, where the products say where they live).
 */
interface Dialect {
  root: 'trackers' | 'targets';
  keys: string[];
  localKeys: string[];
  states: boolean;
}

const TRACKERS: Dialect = { root: 'trackers', keys: V2_KEYS, localKeys: ['type', 'states', 'enabled'], states: true };
const TARGETS: Dialect = { root: 'targets', keys: V2_KEYS.filter((k) => !MOVED_IN_V4.includes(k)), localKeys: ['type', 'enabled'], states: false };
/** Reserved for a later version, where a plant could raise an operation's class or approval (spec 008, R6). */
const RESERVED_OPERATIONS = 'operations';
/** Chave de projeto do destino: também entra no instalador gerado, que é PowerShell. */
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_-]*$/;
const HEADER = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** Mapa de nome da fábrica → nome real no destino (estados e tipos de issue). */
export function readTextMap(r: Reader, value: unknown, field: string, required = true): Record<string, string> | undefined {
  const map = r.record(value, field, required);
  if (!map) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    const name = r.string(v, `${field}.${k}`);
    if (name !== undefined) out[k] = name;
  }
  return out;
}

/**
 * O endereço vai versionado no `factory.yaml`: usuário e senha na URL, ou um token num parâmetro ou
 * num trecho do caminho, são recusados como qualquer outro segredo.
 */
function readMcpUrl(r: Reader, value: unknown, field: string): string | undefined {
  const url = r.string(value, field, false);
  if (url === undefined) return url;
  const parsed = /^https:\/\/[^\s]+$/.test(url) ? URL.parse(url) : null;
  if (!parsed) {
    r.diag.error(r.file, field, 'invalid-url', t('config.trackers.mcpHttps'));
    return undefined;
  }
  const parts = [...parsed.searchParams.values(), ...parsed.pathname.split('/').map(safeDecode)];
  if (parsed.username || parsed.password || parts.some(looksLikeSecret)) {
    r.diag.error(r.file, field, 'secret', t('config.trackers.mcpSecret'));
    return undefined;
  }
  return url;
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function readProject(r: Reader, value: unknown, field: string): string | undefined {
  const project = r.string(value, field);
  if (project === undefined || PROJECT_KEY.test(project)) return project;
  r.diag.error(r.file, field, 'invalid-value', t('config.trackers.projectInvalid'));
  return undefined;
}

function readKey(r: Reader, block: Record<string, unknown>, path: string): { keyEnv?: string; keyHeader?: string } {
  const keyEnv = r.envName(block.keyEnv, `${path}.keyEnv`, false);
  const keyHeader = r.string(block.keyHeader, `${path}.keyHeader`, false);
  if (keyHeader === undefined) return keyEnv ? { keyEnv } : {};
  if (!HEADER.test(keyHeader)) r.diag.error(r.file, `${path}.keyHeader`, 'invalid-value', t('config.trackers.headerInvalid'));
  else if (block.keyEnv === undefined) r.diag.error(r.file, `${path}.keyHeader`, 'key-header-without-key-env', t('config.trackers.headerWithoutKey'));
  return keyEnv && HEADER.test(keyHeader) ? { keyEnv, keyHeader } : {};
}

type TargetBase = Omit<ExternalTarget, 'name' | 'type' | 'enabled' | 'source' | 'approval'>;

/** `statesByType`: um mapa de estados por tipo do preset (só na `schemaVersion` 2). */
function readStatesByType(r: Reader, value: unknown, field: string): Record<string, Record<string, string>> | undefined {
  const map = r.record(value, field);
  if (!map) return undefined;
  const out: Record<string, Record<string, string>> = {};
  for (const [type, states] of Object.entries(map)) {
    const read = readTextMap(r, states, `${field}.${type}`);
    if (read) out[type] = read;
  }
  return out;
}

function readTargetBase(r: Reader, block: Record<string, unknown>, path: string, withStates = true): TargetBase | undefined {
  const mcpServer = r.string(block.mcpServer, `${path}.mcpServer`);
  const mcpUrl = readMcpUrl(r, block.mcpUrl, `${path}.mcpUrl`);
  const project = readProject(r, block.project, `${path}.project`);
  const issueTypes = block.issueTypes === undefined ? undefined : readTextMap(r, block.issueTypes, `${path}.issueTypes`);
  const states = withStates ? readTextMap(r, block.states, `${path}.states`) : {};
  const key = readKey(r, block, path);
  if (!mcpServer || !project || !states) return undefined;
  return { mcpServer, project, states, path, ...(mcpUrl ? { mcpUrl } : {}), ...(issueTypes ? { issueTypes } : {}), ...key };
}

/**
 * `schemaVersion: 1`: o `tracker:` único é o destino externo, com o nome do tipo. A variável da
 * chave vinha em `access.apimKeyEnv` e vira a `keyEnv` dele.
 */
export function readTrackersV1(r: Reader, value: unknown, keyEnv?: string): Targets | undefined {
  const block = r.record(value, 'tracker');
  if (!block) return undefined;
  r.onlyKeys(block, 'tracker', V1_KEYS);
  const type = r.string(block.type, 'tracker.type');
  const base = readTargetBase(r, block, 'tracker');
  if (!type || !base) return undefined;
  const tracker: ExternalTarget = { name: type, type, enabled: true, source: true, approval: 'ask', ...base, ...(keyEnv ? { keyEnv } : {}) };
  return { trackers: { [type]: tracker }, local: { states: {} }, tracker };
}

function readLocal(r: Reader, value: unknown, dialect: Dialect): LocalTarget | undefined {
  const field = `${dialect.root}.${LOCAL}`;
  const l = r.record(value ?? {}, field);
  if (!l) return undefined;
  r.onlyKeys(l, field, dialect.localKeys);
  if (l.type !== undefined && l.type !== LOCAL) r.diag.error(r.file, `${field}.type`, 'invalid-type', t('config.trackers.localType', { local: LOCAL }));
  if (l.enabled === false) r.diag.error(r.file, `${field}.enabled`, 'local-board-required', t('config.trackers.localRequired'));
  const states = l.states === undefined ? {} : readTextMap(r, l.states, `${field}.states`);
  return states ? { states } : undefined;
}

/** The type is only a name here: which adapter it is, of the engine or of the preset, is known once the preset is loaded (spec 008). */
function readType(r: Reader, value: unknown, name: string, path: string): string | undefined {
  return value === undefined ? name : r.string(value, `${path}.type`);
}

/** The optional keys of a target. Whether it takes a `repository` is the adapter's: src/config/target-adapters.ts. */
function readExtra(r: Reader, block: Record<string, unknown>, path: string): Pick<ExternalTarget, 'statesByType' | 'repository'> {
  const statesByType = block.statesByType === undefined ? undefined : readStatesByType(r, block.statesByType, `${path}.statesByType`);
  const repository = r.string(block.repository, `${path}.repository`, false);
  return { ...(repository ? { repository } : {}), ...(statesByType ? { statesByType } : {}) };
}

function readApproval(r: Reader, value: unknown, path: string): 'ask' | undefined {
  if (value === undefined || value === 'ask') return 'ask';
  r.diag.error(r.file, `${path}.approval`, 'approval-required', t('config.trackers.approvalRequired'));
  return undefined;
}

export function checkKeys(r: Reader, block: Record<string, unknown>, path: string, dialect: Pick<Dialect, 'keys' | 'states'>): void {
  const reserved = !dialect.states && block[RESERVED_OPERATIONS] !== undefined;
  if (reserved) r.diag.error(r.file, `${path}.${RESERVED_OPERATIONS}`, 'plant-operations-reserved', t('config.trackers.operationsReserved'));
  r.onlyKeys(block, path, reserved ? [...dialect.keys, RESERVED_OPERATIONS] : dialect.keys);
}

export function readTargetName(r: Reader, name: string, path: string): void {
  if (!TARGET_NAME.test(name)) r.diag.error(r.file, path, 'invalid-name', t('config.trackers.nameInvalid'));
}

export function readWiring(r: Reader, block: Record<string, unknown>, path: string): Wiring | undefined {
  const approval = readApproval(r, block.approval, path);
  const mcpServer = r.string(block.mcpServer, `${path}.mcpServer`);
  const mcpUrl = readMcpUrl(r, block.mcpUrl, `${path}.mcpUrl`);
  const key = readKey(r, block, path);
  return approval && mcpServer ? { approval, mcpServer, path, ...(mcpUrl ? { mcpUrl } : {}), ...key } : undefined;
}

function readExternal(r: Reader, name: string, value: unknown, dialect: Dialect): ExternalTarget | undefined {
  const path = `${dialect.root}.${name}`;
  readTargetName(r, name, path);
  const block = r.record(value, path);
  if (!block) return undefined;
  checkKeys(r, block, path, dialect);
  const type = readType(r, block.type, name, path);
  const approval = readApproval(r, block.approval, path);
  const enabled = r.boolean(block.enabled, `${path}.enabled`, false) ?? true;
  // In 4 the origin says which target is the source (src/config/products.ts); every block starts as one.
  const source = r.boolean(block.source, `${path}.source`, false) ?? true;
  const base = readTargetBase(r, block, path, dialect.states);
  const extra = readExtra(r, block, path);
  if (!type || !approval || !base) return undefined;
  return { name, type, enabled, source, approval, ...base, ...extra };
}

function checkTargets(r: Reader, trackers: Record<string, ExternalTarget>, root: Dialect['root']): ExternalTarget | undefined {
  const servers = new Map<string, string>();
  for (const target of Object.values(trackers)) {
    const other = servers.get(target.mcpServer);
    if (other) r.diag.error(r.file, `${target.path}.mcpServer`, 'duplicate-server', t('config.trackers.serverRepeated', { server: target.mcpServer, other }));
    servers.set(target.mcpServer, target.name);
  }
  const enabled = Object.values(trackers).filter((target) => target.enabled);
  if (enabled.length === 1 && enabled[0]!.source) return enabled[0];
  r.diag.error(r.file, root, 'single-external-target', notOneTarget(enabled));
  return undefined;
}

/** Por que não há exatamente um destino externo habilitado que é origem. */
function notOneTarget(enabled: ExternalTarget[]): string {
  if (enabled.length === 0) return t('config.trackers.noneEnabled');
  if (enabled.length > 1) return t('config.trackers.manyEnabled', { names: enabled.map((target) => target.name).join(', ') });
  return t('config.trackers.notSource', { name: enabled[0]!.name });
}

/** `schemaVersion: 2` e 3: um bloco por destino em `trackers`; o `local` é o board e pode faltar. */
export function readTrackersV2(r: Reader, value: unknown): Targets | undefined {
  return readBlocks(r, value, TRACKERS);
}

/** `schemaVersion: 4`: the same blocks under `targets`, without states and source (spec 007 R3). */
export function readTargetsV4(r: Reader, value: unknown): Targets | undefined {
  return readBlocks(r, value, TARGETS);
}

function readBlocks(r: Reader, value: unknown, dialect: Dialect): Targets | undefined {
  const blocks = r.record(value, dialect.root);
  if (!blocks) return undefined;
  const before = r.diag.errors.length;
  const local = readLocal(r, blocks[LOCAL], dialect);
  const trackers: Record<string, ExternalTarget> = {};
  for (const [name, block] of Object.entries(blocks)) {
    if (name === LOCAL) continue;
    const target = readExternal(r, name, block, dialect);
    if (target) trackers[name] = target;
  }
  // Com um bloco já recusado, a contagem de destinos habilitados só repetiria o mesmo erro.
  const tracker = r.diag.errors.length === before ? checkTargets(r, trackers, dialect.root) : undefined;
  return local && tracker ? { trackers, local, tracker } : undefined;
}

/** Nome da coluna do board local para um estado da fábrica. */
export function localStateName(local: LocalTarget, state: string): string {
  return local.states[state] ?? state;
}
