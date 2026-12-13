import { rmSync } from 'node:fs';
import { formatUsd, type HookIO, message, minutesSince, projectDir, readJsonFile, readManifest, readPayload, sessionCost, statePaths } from './common.js';

/**
 * The factory's Stop hook: when the active station has already requested its final transition, shows
 * the consumption (time and estimated cost) and ends the station (contracts/hooks.md).
 */
export function stop(io: HookIO): void {
  const payload = readPayload(io);
  if (payload === null) return;
  const project = projectDir(io, payload);
  const paths = statePaths(project, payload.session_id);
  const state = readJsonFile(paths.state);
  if (state === null || !state.transitioned) return;
  const spent = sessionCost(paths.cost) - Number(state.costAtStart ?? 0);
  rmSync(paths.state, { force: true });
  const manifest = readManifest(project);
  io.out(JSON.stringify({ systemMessage: message(manifest, 'hooks.stop.done', { station: state.station, minutes: minutesSince(state.startedAt), spent: formatUsd(manifest, spent) }) }));
}
