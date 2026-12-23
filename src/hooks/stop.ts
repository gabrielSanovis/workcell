import { rmSync } from 'node:fs';
import { formatUsd, type HookIO, type Loose, message, minutesSince, projectDir, readJsonFile, readManifest, readPayload, sessionCost, statePaths } from './common.js';
import { settleRequests } from './requests.js';

/**
 * When the active station has already requested its final transition, ends the station and returns the
 * consumption (time and estimated cost).
 */
function finishStation(project: string, payload: Loose): string {
  const paths = statePaths(project, payload.session_id);
  const state = readJsonFile(paths.state);
  if (state === null || !state.transitioned) return '';
  const spent = sessionCost(paths.cost) - Number(state.costAtStart ?? 0);
  rmSync(paths.state, { force: true });
  const manifest = readManifest(project);
  return message(manifest, 'hooks.stop.done', { station: state.station, minutes: minutesSince(state.startedAt), spent: formatUsd(manifest, spent) });
}

/** The manifest, or `null` when it is missing or damaged: without it, there is no board to look at. */
function manifestOrNull(project: string): Loose {
  try {
    return readManifest(project);
  } catch {
    return null;
  }
}

/**
 * The factory's Stop hook (contracts/hooks.md): confirms the board requests of the session, with or
 * without an active station, and ends a station that is done. What there is to say goes in one output.
 */
export async function stop(io: HookIO): Promise<void> {
  const payload = readPayload(io);
  if (payload === null) return;
  const project = projectDir(io, payload);
  const manifest = manifestOrNull(project);
  const dropped = manifest === null ? '' : await settleRequests(io, project, manifest, payload, { hook: 'stop' });
  const said = [dropped, finishStation(project, payload)].filter((text) => text !== '');
  if (said.length > 0) io.out(JSON.stringify({ systemMessage: said.join('\n\n') }));
}
