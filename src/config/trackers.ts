import { formatTypes } from '../tracker/registry.js';
import { looksLikeSecret, type Reader } from './check.js';

/**
 * Destinos das escritas (docs/specs/005-board-local/contracts/configuracao.md): na `schemaVersion` 2, um
 * bloco por destino em `trackers.<nome>`; na 1, o `tracker:` único vira o mesmo modelo, com o board
 * local padrão (Princípio VIII: a 1 continua aceita até a próxima MAJOR).
 */

export interface ExternalTarget {
  name: string;
  type: string;
  enabled: boolean;
  /** As issues deste destino também são lidas como origem. */
  source: boolean;
  /** Nesta versão, destino externo sempre pede aval (FR-031). */
  approval: 'ask';
  mcpServer: string;
  mcpUrl?: string;
  project: string;
  issueTypes?: Record<string, string>;
  states: Record<string, string>;
  /**
   * Tipo do preset → estado da fábrica → status, para os tipos cujo workflow tem outros status
   * (ex.: um tipo `Incident` com workflow próprio). Vale antes de `states` para as issues desse tipo.
   */
  statesByType?: Record<string, Record<string, string>>;
  /** Variável de ambiente com a chave do servidor MCP do destino (nunca o valor). */
  keyEnv?: string;
  /** Cabeçalho em que a chave vai no servidor MCP gerenciado (`mcpUrl`). */
  keyHeader?: string;
  /** Onde o bloco está no `factory.yaml`, para os erros apontarem o campo certo. */
  path: string;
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
const V2_KEYS = ['type', 'mcpServer', 'mcpUrl', 'keyEnv', 'keyHeader', 'project', 'issueTypes', 'states', 'statesByType', 'approval', 'enabled', 'source'];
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
    r.diag.error(r.file, field, 'invalid-url', 'o endereço do MCP precisa ser https');
    return undefined;
  }
  const parts = [...parsed.searchParams.values(), ...parsed.pathname.split('/').map(safeDecode)];
  if (parsed.username || parsed.password || parts.some(looksLikeSecret)) {
    r.diag.error(r.file, field, 'secret', 'o endereço do MCP leva um usuário, uma senha ou um token. Segredo nunca vai em arquivo: use keyEnv com o nome da variável de ambiente.');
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
  r.diag.error(r.file, field, 'invalid-value', 'a chave do projeto no destino tem letras, números, _ e hífen, começando por letra (ex.: DEMO)');
  return undefined;
}

function readKey(r: Reader, t: Record<string, unknown>, path: string): { keyEnv?: string; keyHeader?: string } {
  const keyEnv = r.envName(t.keyEnv, `${path}.keyEnv`, false);
  const keyHeader = r.string(t.keyHeader, `${path}.keyHeader`, false);
  if (keyHeader === undefined) return keyEnv ? { keyEnv } : {};
  if (!HEADER.test(keyHeader)) r.diag.error(r.file, `${path}.keyHeader`, 'invalid-value', 'nome de cabeçalho HTTP: letras, números e hífen');
  else if (t.keyEnv === undefined) r.diag.error(r.file, `${path}.keyHeader`, 'key-header-without-key-env', 'keyHeader só vale com keyEnv, a variável com a chave');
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

function readTargetBase(r: Reader, t: Record<string, unknown>, path: string): TargetBase | undefined {
  const mcpServer = r.string(t.mcpServer, `${path}.mcpServer`);
  const mcpUrl = readMcpUrl(r, t.mcpUrl, `${path}.mcpUrl`);
  const project = readProject(r, t.project, `${path}.project`);
  const issueTypes = t.issueTypes === undefined ? undefined : readTextMap(r, t.issueTypes, `${path}.issueTypes`);
  const states = readTextMap(r, t.states, `${path}.states`);
  const key = readKey(r, t, path);
  if (!mcpServer || !project || !states) return undefined;
  return { mcpServer, project, states, path, ...(mcpUrl ? { mcpUrl } : {}), ...(issueTypes ? { issueTypes } : {}), ...key };
}

/**
 * `schemaVersion: 1`: o `tracker:` único é o destino externo, com o nome do tipo. A variável da
 * chave vinha em `access.apimKeyEnv` e vira a `keyEnv` dele.
 */
export function readTrackersV1(r: Reader, value: unknown, keyEnv?: string): Targets | undefined {
  const t = r.record(value, 'tracker');
  if (!t) return undefined;
  r.onlyKeys(t, 'tracker', V1_KEYS);
  const type = r.string(t.type, 'tracker.type');
  const base = readTargetBase(r, t, 'tracker');
  if (!type || !base) return undefined;
  const tracker: ExternalTarget = { name: type, type, enabled: true, source: true, approval: 'ask', ...base, ...(keyEnv ? { keyEnv } : {}) };
  return { trackers: { [type]: tracker }, local: { states: {} }, tracker };
}

function readLocal(r: Reader, value: unknown): LocalTarget | undefined {
  const field = `trackers.${LOCAL}`;
  const l = r.record(value ?? {}, field);
  if (!l) return undefined;
  r.onlyKeys(l, field, ['type', 'states', 'enabled']);
  if (l.type !== undefined && l.type !== LOCAL) r.diag.error(r.file, `${field}.type`, 'invalid-type', `o bloco ${LOCAL} é o board local; o tipo dele é ${LOCAL}`);
  if (l.enabled === false) r.diag.error(r.file, `${field}.enabled`, 'local-board-required', 'o board local recebe toda escrita da fábrica e não pode ser desabilitado');
  const states = l.states === undefined ? {} : readTextMap(r, l.states, `${field}.states`);
  return states ? { states } : undefined;
}

function readType(r: Reader, value: unknown, name: string, path: string): string | undefined {
  const type = value === undefined ? name : r.string(value, `${path}.type`);
  if (type === undefined) return undefined;
  const known = formatTypes().filter((f) => f !== LOCAL);
  if (known.includes(type)) return type;
  r.diag.error(r.file, `${path}.type`, 'unknown-type', `o motor não tem destino do tipo ${type}; os tipos são ${known.join(', ')}`);
  return undefined;
}

function readApproval(r: Reader, value: unknown, path: string): 'ask' | undefined {
  if (value === undefined || value === 'ask') return 'ask';
  r.diag.error(r.file, `${path}.approval`, 'approval-required', 'nesta versão, destino externo sempre pede aval: use approval: ask');
  return undefined;
}

function readExternal(r: Reader, name: string, value: unknown): ExternalTarget | undefined {
  const path = `trackers.${name}`;
  if (!TARGET_NAME.test(name)) r.diag.error(r.file, path, 'invalid-name', 'nome de destino: letras minúsculas, números e hífen, começando por letra');
  const t = r.record(value, path);
  if (!t) return undefined;
  r.onlyKeys(t, path, V2_KEYS);
  const type = readType(r, t.type, name, path);
  const approval = readApproval(r, t.approval, path);
  const enabled = r.boolean(t.enabled, `${path}.enabled`, false) ?? true;
  const source = r.boolean(t.source, `${path}.source`, false) ?? true;
  const base = readTargetBase(r, t, path);
  const statesByType = t.statesByType === undefined ? undefined : readStatesByType(r, t.statesByType, `${path}.statesByType`);
  if (!type || !approval || !base) return undefined;
  return { name, type, enabled, source, approval, ...base, ...(statesByType ? { statesByType } : {}) };
}

function checkTargets(r: Reader, trackers: Record<string, ExternalTarget>): ExternalTarget | undefined {
  const servers = new Map<string, string>();
  for (const t of Object.values(trackers)) {
    const other = servers.get(t.mcpServer);
    if (other) r.diag.error(r.file, `${t.path}.mcpServer`, 'duplicate-server', `o servidor ${t.mcpServer} já é do destino ${other}`);
    servers.set(t.mcpServer, t.name);
  }
  const enabled = Object.values(trackers).filter((t) => t.enabled);
  if (enabled.length === 1 && enabled[0]!.source) return enabled[0];
  const why = enabled.length === 0 ? 'nenhum está habilitado' : enabled.length > 1 ? `estão habilitados ${enabled.map((t) => t.name).join(', ')}` : `${enabled[0]!.name} não é origem (source: false)`;
  r.diag.error(r.file, 'trackers', 'single-external-target', `nesta versão, a fábrica precisa de exatamente um destino externo habilitado, que também é a origem das issues; ${why}`);
  return undefined;
}

/** `schemaVersion: 2`: um bloco por destino; o `local` é o board e pode faltar. */
export function readTrackersV2(r: Reader, value: unknown): Targets | undefined {
  const blocks = r.record(value, 'trackers');
  if (!blocks) return undefined;
  const before = r.diag.errors.length;
  const local = readLocal(r, blocks[LOCAL]);
  const trackers: Record<string, ExternalTarget> = {};
  for (const [name, block] of Object.entries(blocks)) {
    if (name === LOCAL) continue;
    const target = readExternal(r, name, block);
    if (target) trackers[name] = target;
  }
  // Com um bloco já recusado, a contagem de destinos habilitados só repetiria o mesmo erro.
  const tracker = r.diag.errors.length === before ? checkTargets(r, trackers) : undefined;
  return local && tracker ? { trackers, local, tracker } : undefined;
}

/** Nome da coluna do board local para um estado da fábrica. */
export function localStateName(local: LocalTarget, state: string): string {
  return local.states[state] ?? state;
}
