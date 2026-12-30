import { BOARD_SERVER } from '../board/config.js';
import type { ForgePlace } from '../board/code.js';
import { t } from '../i18n/index.js';
import { REPO_SERVER } from '../repository/names.js';
import { adapterTypes, forgeTypes } from '../tracker/registry.js';
import { isRecord, type Reader } from './check.js';
import { type ImpactLevels, readImpact } from './impact.js';
import { branchCanBe, isBranchName, isBranchTemplate } from './ref-name.js';
import { checkKeys, type ExternalTarget, LOCAL, readTargetName, readTargetsV4, readWiring, type Targets, type Wiring } from './trackers.js';

/**
 * The forge target of the plant (docs/specs/009-repository-forge/contracts/configuration.md): where the
 * branches, the pull requests and the reviews of the project are. At most one enabled, next to the tracker,
 * which goes on being the only origin.
 */

export interface ForgeTarget extends Wiring {
  name: string;
  type: string;
  enabled: boolean;
  repository: string;
  /** The branch pull requests target; the factory never writes to it. */
  base: string;
  /** The template of an item's branch, with one `{key}`. */
  branch: string;
  impact?: ImpactLevels;
  /** Whether the hook takes the key variables out of each shell command; `false` leaves them visible. */
  hideKeys: boolean;
  /** Preset product → how it lives in the pull request (`products.<p>.lives.<forge>`). */
  places: Record<string, ForgePlace>;
}

/** The forges the plant declares, and the enabled one; both absent in a plant without a forge. */
export interface ForgeTargets {
  forges?: Record<string, ForgeTarget>;
  forge?: ForgeTarget;
}

export type PlantTargets = Targets & ForgeTargets;

const DEFAULT_BRANCH = 'factory/{key}';
const FORGE_ONLY = ['base', 'branch', 'impact'];
const FORGE_KEYS = ['type', 'mcpServer', 'mcpUrl', 'keyEnv', 'keyHeader', 'approval', 'enabled', 'repository', 'hideKeys', ...FORGE_ONLY];
/** GitHub `owner/name`: the owner has letters, digits and hyphens; the name also dots and underscores. */
export const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;

/**
 * Whether a block is of a forge. The type says it when the engine ships the adapter; one of the preset is not
 * loaded yet, so the block's own keys do, and src/config/target-adapters.ts checks it against the adapter.
 */
function isForgeBlock(name: string, block: unknown): boolean {
  if (!isRecord(block)) return false;
  const type = block.type ?? name;
  if (typeof type !== 'string' || adapterTypes().includes(type)) return false;
  return forgeTypes().includes(type) || (block.project === undefined && FORGE_ONLY.some((key) => block[key] !== undefined));
}

function readRepository(r: Reader, value: unknown, field: string): string | undefined {
  const repository = r.string(value, field);
  if (repository === undefined || REPOSITORY.test(repository)) return repository;
  r.diag.error(r.file, field, 'invalid-value', t('config.trackers.repositoryInvalid'));
  return undefined;
}

function readBase(r: Reader, value: unknown, field: string): string | undefined {
  const base = r.string(value, field);
  if (base === undefined || isBranchName(base)) return base;
  r.diag.error(r.file, field, 'invalid-value', t('config.forge.baseInvalid'));
  return undefined;
}

function readBranch(r: Reader, value: unknown, field: string, base: string | undefined): string | undefined {
  const branch = r.string(value ?? DEFAULT_BRANCH, field);
  if (branch === undefined) return undefined;
  if (!isBranchTemplate(branch)) r.diag.error(r.file, field, 'invalid-branch-template', t('config.forge.branchInvalid', { example: DEFAULT_BRANCH }));
  else if (base !== undefined && branchCanBe(branch, base)) r.diag.error(r.file, field, 'invalid-branch-template', t('config.forge.branchIsBase', { branch, base }));
  else return branch;
  return undefined;
}

/** The text of `key-visible-to-shell`: what the factory does about the key depends on `hideKeys`. */
export const keyWarning = (env: string, hideKeys: boolean): string => t(hideKeys ? 'config.forge.keyVisible' : 'config.forge.keyShown', { env });

function readHideKeys(r: Reader, value: unknown, path: string, keyEnv: string | undefined): boolean {
  const hideKeys = r.boolean(value, `${path}.hideKeys`, false) ?? true;
  if (keyEnv) r.diag.warn(r.file, `${path}.keyEnv`, 'key-visible-to-shell', keyWarning(keyEnv, hideKeys));
  return hideKeys;
}

function readForge(r: Reader, name: string, value: Record<string, unknown>): ForgeTarget | undefined {
  const path = `targets.${name}`;
  readTargetName(r, name, path);
  checkKeys(r, value, path, { keys: FORGE_KEYS, states: false });
  const enabled = r.boolean(value.enabled, `${path}.enabled`, false) ?? true;
  const wiring = readWiring(r, value, path);
  const repository = readRepository(r, value.repository, `${path}.repository`);
  const base = readBase(r, value.base, `${path}.base`);
  const branch = readBranch(r, value.branch, `${path}.branch`, base);
  const impact = readImpact(r, value.impact, `${path}.impact`);
  const hideKeys = readHideKeys(r, value.hideKeys, path, wiring?.keyEnv);
  if (!wiring || !repository || !base || !branch) return undefined;
  // A `type` that is no text does not get here: the block would not have been taken for a forge.
  return { name, type: String(value.type ?? name), enabled, ...wiring, repository, base, branch, hideKeys, ...(impact ? { impact } : {}), places: {} };
}

/** No two targets share a server, nor take the name of one of the factory's own. */
function checkServers(r: Reader, trackers: Record<string, ExternalTarget>, forges: Record<string, ForgeTarget>): void {
  const owners = new Map([BOARD_SERVER, REPO_SERVER].map((server) => [server, t('config.forge.factoryServer')]));
  for (const target of [...Object.values(trackers), ...Object.values(forges)]) {
    const other = owners.get(target.mcpServer);
    if (other) r.diag.error(r.file, `${target.path}.mcpServer`, 'duplicate-server', t('config.trackers.serverRepeated', { server: target.mcpServer, other }));
    owners.set(target.mcpServer, target.name);
  }
}

/** The `targets` of a plant on `schemaVersion` 4: the forges apart, the rest as before (spec 007 R3). */
export function readPlantTargets(r: Reader, value: unknown): PlantTargets | undefined {
  const isForge = ([name, block]: [string, unknown]): boolean => name !== LOCAL && isForgeBlock(name, block);
  const blocks = isRecord(value) ? Object.entries(value) : [];
  const found = blocks.filter(isForge) as [string, Record<string, unknown>][];
  if (found.length === 0) return readTargetsV4(r, value);
  const targets = readTargetsV4(r, Object.fromEntries(blocks.filter((entry) => !isForge(entry))));
  const read = found.map(([name, block]) => readForge(r, name, block));
  if (!targets || !read.every((f) => f !== undefined)) return undefined;
  const forges = Object.fromEntries(read.map((f) => [f.name, f]));
  checkServers(r, targets.trackers, forges);
  const enabled = read.filter((f) => f.enabled);
  if (enabled.length > 1) r.diag.error(r.file, 'targets', 'single-forge-target', t('config.forge.many', { names: enabled.map((f) => f.name).join(', ') }));
  return { ...targets, forges, ...(enabled.length === 1 ? { forge: enabled[0]! } : {}) };
}

const PLACE = 'pullRequest';
const PLACES: readonly ForgePlace[] = ['draft', 'ready', 'description', 'review', 'merged'];
/** Places the spec keeps for an issue that is not done: refused now, saying which one brings them. */
const RESERVED_PLACES: Readonly<Record<string, string>> = { comment: '#92' };

/** `products.<p>.lives.<forge>`: `{ pullRequest: draft | ready | description | review | merged }`, the same for every issue type. */
export function readForgePlace(r: Reader, product: string, field: string, value: unknown, forge: ForgeTarget): void {
  const place = r.record(value, field);
  if (!place) return;
  const unsupported = Object.keys(place).filter((k) => k !== PLACE);
  for (const key of unsupported) r.diag.error(r.file, `${field}.${key}`, 'unsupported-place', t('config.placeUnsupported', { key, target: forge.name, places: PLACE }));
  if (place[PLACE] === undefined) {
    if (unsupported.length === 0) r.diag.error(r.file, field, 'unmapped-product', t('config.forge.placeEmpty', { product, target: forge.name, values: PLACES.join(', ') }));
    return;
  }
  const word = r.string(place[PLACE], `${field}.${PLACE}`);
  if (word === undefined) return;
  const found = PLACES.find((p) => p === word);
  if (found) forge.places[product] = found;
  else {
    const issues = Object.hasOwn(RESERVED_PLACES, word) ? RESERVED_PLACES[word]! : undefined;
    const message = issues ? t('config.forge.placeReserved', { value: word, issues, values: PLACES.join(', ') }) : t('config.forge.placeInvalid', { values: PLACES.join(', ') });
    r.diag.error(r.file, `${field}.${PLACE}`, 'invalid-place-value', message);
  }
}
