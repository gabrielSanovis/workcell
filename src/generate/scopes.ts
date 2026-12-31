import type { ManifestScope } from '../board/manifest.js';
import type { StationSetup } from '../config/factory-config.js';
import type { FactoryModel } from '../factory.js';
import { getProvider } from '../provider/registry.js';
import { sha256Text } from '../util/hash.js';
import type { TextFile } from './skills.js';
import { stableJson } from './text.js';

/** The scope of the stations with hosts in the plant (#92): one settings file each, for a session of that station only. */

const scopeFile = (station: string): string => `.claude/factory/scopes/${station}.json`;

/** What the hook compares the session with; the mark changes with the hosts, so a session from before does not count. */
export function stationScope({ station: { id }, environment }: StationSetup): ManifestScope | undefined {
  if (!environment?.hosts) return undefined;
  const { name, hosts } = environment;
  return { environment: name, mark: `${id}:${sha256Text(hosts.join('\n')).slice(0, 12)}`, command: getProvider().scopeCommand(scopeFile(id)) };
}

export function generateScopes(model: FactoryModel): TextFile[] {
  return model.setups.flatMap((setup) => {
    const scope = stationScope(setup);
    return scope ? [{ path: scopeFile(setup.station.id), content: stableJson(getProvider().scopeSettings(setup.environment!.hosts!, scope.mark)) }] : [];
  });
}
