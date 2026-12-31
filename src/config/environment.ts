import { isIP } from 'node:net';
import { t } from '../i18n/index.js';
import type { Reader } from './check.js';

/**
 * `stations.<id>.environment` of the plant: where the station tests, and the hosts its commands may reach (#92).
 * The hosts become the allowed domains of the provider's sandbox, in a settings file only of that station's session.
 */

const ENVIRONMENTS = ['local', 'preview', 'staging'] as const;

export interface StationEnvironment {
  name: (typeof ENVIRONMENTS)[number];
  /** Absent: nothing limits the network of the station, which only happens with `local`. */
  hosts?: string[];
}

/** An exact name with a dot: a star, an address, a port or a name of this computer says more, or something else, than one host. */
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;
const isHost = (host: string): boolean => HOST.test(host) && isIP(host) === 0 && !host.endsWith('.localhost');

function readHosts(r: Reader, value: unknown, field: string): string[] | undefined {
  const hosts = r.stringList(value, field, false);
  for (const [i, host] of (hosts ?? []).entries()) {
    if (!isHost(host)) r.diag.error(r.file, `${field}[${i}]`, 'scope-too-wide', t('config.environment.host', { host }));
  }
  return hosts && [...new Set(hosts)].sort();
}

function readName(r: Reader, value: unknown, field: string): StationEnvironment['name'] | undefined {
  const word = r.string(value, field);
  const name = ENVIRONMENTS.find((one) => one === word);
  if (word === undefined || name) return name;
  const values = ENVIRONMENTS.join(', ');
  if (/^prod/i.test(word)) r.diag.error(r.file, field, 'production-scope', t('config.environment.production', { values }));
  else r.diag.error(r.file, field, 'invalid-value', t('config.environment.name', { values }));
  return undefined;
}

export function readEnvironment(r: Reader, value: unknown, field: string): { environment?: StationEnvironment } {
  if (value === undefined) return {};
  const environment = r.record(value, field);
  if (!environment) return {};
  r.onlyKeys(environment, field, ['name', 'hosts']);
  const name = readName(r, environment.name, `${field}.name`);
  const hosts = readHosts(r, environment.hosts, `${field}.hosts`);
  if (!name) return {};
  if (name !== 'local' && !hosts?.length) r.diag.error(r.file, `${field}.hosts`, 'missing-hosts', t('config.environment.noHosts', { name }));
  return { environment: { name, ...(hosts ? { hosts } : {}) } };
}
