import { formatUsd, type HookIO, message, minutesSince, projectDir, readJsonFile, readManifest, readPayload, statePaths, writeJsonFile } from './common.js';

/**
 * The factory status line: stores the session cost (cost.total_cost_usd) for the limits and shows the
 * active station and the consumption (spec 004, R3).
 */
export function statusline(io: HookIO): void {
  const payload = readPayload(io);
  if (payload === null) return;
  const project = projectDir(io, payload);
  const paths = statePaths(project, payload.session_id);
  const total = payload.cost?.total_cost_usd;
  const usd = total === undefined || total === null ? 0 : Number(total);
  writeJsonFile(paths.cost, { usd });
  // The texts come from the manifest, in the factory's language; without it, only the tool's name.
  const manifest = readManifest(project);
  if (manifest === null) return io.out('workcell');
  const state = readJsonFile(paths.state);
  if (state === null) return io.out(message(manifest, 'hooks.status.factory', { factory: manifest.factory }));
  const spent = usd - Number(state.costAtStart ?? 0);
  io.out(message(manifest, 'hooks.status.station', { factory: manifest.factory, station: state.station, minutes: minutesSince(state.startedAt), spent: formatUsd(manifest, spent) }));
}
