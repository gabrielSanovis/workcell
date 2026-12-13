import { formatUsd, type HookIO, message, minutesSince, projectDir, readJsonFile, readManifest, readPayload, statePaths, writeJsonFile } from './common.js';

/**
 * Linha de status da fábrica: guarda o custo da sessão (cost.total_cost_usd) para os limites e mostra
 * a estação ativa e o consumo (spec 004, R3).
 */
export function statusline(io: HookIO): void {
  const payload = readPayload(io);
  if (payload === null) return;
  const project = projectDir(io, payload);
  const paths = statePaths(project, payload.session_id);
  const total = payload.cost?.total_cost_usd;
  const usd = total === undefined || total === null ? 0 : Number(total);
  writeJsonFile(paths.cost, { usd });
  // Os textos vêm do manifest, no idioma da fábrica; sem ele, só o nome da ferramenta.
  const manifest = readManifest(project);
  if (manifest === null) return io.out('workcell');
  const state = readJsonFile(paths.state);
  if (state === null) return io.out(message(manifest, 'hooks.status.factory', { factory: manifest.factory }));
  const spent = usd - Number(state.costAtStart ?? 0);
  io.out(message(manifest, 'hooks.status.station', { factory: manifest.factory, station: state.station, minutes: minutesSince(state.startedAt), spent: formatUsd(manifest, spent) }));
}
