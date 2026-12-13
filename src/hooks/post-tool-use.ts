import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { BATCH_RECORDED } from '../board/batch.js';
import {
  agentId,
  agentName,
  batchOf,
  boardTool,
  findTarget,
  givenVerdict,
  type HookIO,
  invokeBoard,
  isRecord,
  type Loose,
  message,
  nowSeconds,
  projectDir,
  readJsonFile,
  readManifest,
  readPayload,
  s,
  statePaths,
  type StatePaths,
  VERDICT_CODES,
  writeJsonFile,
} from './common.js';

/**
 * Hook do inspetor (PostToolUse do Agent e da ferramenta de veredito do board, e SubagentStop do
 * inspetor): registra o veredito do inspetor da estação ativa e o lote que ele viu, já convertido para
 * cada destino. O PreToolUse só deixa gravar com o último veredito APPROVED e com o mesmo texto; depois
 * de maxReturns devoluções, mais uma reprovação para a estação (FR-013, contracts/hooks.md).
 *
 * Também roda depois das ferramentas dos destinos externos (PostToolUse e PostToolUseFailure): a
 * leitura de uma issue e o resultado de cada escrita vão para o board (spec 005).
 *
 * O veredito é um código (APPROVED ou REJECTED) que o inspetor passa à ferramenta de veredito do board,
 * de dentro do subagente: o hook lê o campo code da chamada, nunca o texto (issue #37). O lote vem do
 * prompt do Agent, ligado ao veredito pelo id do subagente. Em primeiro plano o veredito chega antes e
 * espera o PostToolUse do Agent; em segundo plano o Agent volta antes, com o lote e o id, e a inspeção
 * fica WAITING até o veredito desse mesmo id.
 */

/** O texto final de uma ferramenta: string ou blocos `{ type, text }`. */
function responseText(response: Loose): string {
  if (typeof response === 'string') return response;
  if (response === undefined || response === null) return '';
  // Ferramenta MCP: a resposta pode ser a lista de blocos direto, sem o { content }.
  const source = Array.isArray(response) ? response : response.content;
  return (Array.isArray(source) ? source : [source])
    .filter((b) => b && b.text)
    .map((b) => s(b.text))
    .join('\n');
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Os hooks do Agent, do veredito e do fim do subagente rodam em processos separados, sem ordem
 * garantida, e cada um lê e grava o state.json inteiro. O trecho da inspeção roda com uma trava por
 * sessão (um arquivo `.lock` criado só se não existe), para um não apagar o que o outro gravou. Trava
 * mais velha que 30 s é de um processo que morreu.
 */
function lockState(statePath: string, warn: () => void): () => void {
  const lock = `${statePath}.lock`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      return () => rmSync(lock, { force: true });
    } catch {
      if (staleLock(lock)) continue;
      if (Date.now() > deadline) {
        warn();
        return () => undefined;
      }
      sleep(25);
    }
  }
}

function staleLock(lock: string): boolean {
  try {
    if (Date.now() - statSync(lock).mtimeMs <= 30_000) return false;
    rmSync(lock, { force: true });
    return true;
  } catch {
    return !existsSync(lock);
  }
}

class PostToolUse {
  private payload: Loose = null;
  private project = '';
  private manifest: Loose = null;
  private paths!: StatePaths;
  private state: Loose = null;
  private station: Loose = null;
  private stationId = '';
  private inspector = '';
  private tool = '';

  constructor(private readonly io: HookIO) {}

  private msg(key: string, params: Record<string, unknown> = {}): string {
    return message(this.manifest, key, params);
  }

  private log(text: string): void {
    this.io.err(`${this.msg('hooks.log', { hook: 'post-tool-use', message: text })}\n`);
  }

  private saveState(): void {
    writeJsonFile(this.paths.state, this.state);
  }

  async run(): Promise<void> {
    this.payload = readPayload(this.io);
    if (this.payload === null) return;
    this.project = projectDir(this.io, this.payload);
    this.manifest = readManifest(this.project);
    if (this.manifest === null) return;
    this.tool = s(this.payload.tool_name);
    if (this.tool === boardTool(this.manifest, 'record_batch')) return this.recordedBatch();
    const target = findTarget(this.manifest, this.tool);
    if (target !== null) return this.targetResult(target.target);
    if (this.payload.hook_event_name === 'PostToolUseFailure') return;
    this.paths = statePaths(this.project, this.payload.session_id);
    if (!existsSync(this.paths.state)) return;
    const unlock = lockState(this.paths.state, () => this.log(this.msg('hooks.log.lockTimeout')));
    try {
      await this.inspection();
    } finally {
      unlock();
    }
  }

  /**
   * O que o PreToolUse só marca como pendente é confirmado aqui, depois que a ferramenta deu certo: o
   * lote no board (record_batch) e a transição final da estação. Se o board recusar o lote, ou a pessoa
   * recusar a transição na caixa de confirmação, nada fica marcado.
   */
  private confirmPending(apply: (state: Loose) => void): void {
    if (this.payload.hook_event_name !== 'PostToolUse') return;
    const paths = statePaths(this.project, this.payload.session_id);
    const state = readJsonFile(paths.state);
    if (state === null) return;
    apply(state);
    writeJsonFile(paths.state, state);
  }

  /** O board responde com o marcador de lote gravado só quando gravou; recusa e erro não marcam nada. */
  private recordedBatch(): void {
    if (!responseText(this.payload.tool_response).includes(BATCH_RECORDED)) return;
    this.confirmPending((state) => {
      if (state.inspection) state.inspection.recorded = true;
    });
  }

  /** Leitura de issue ou escrita num destino externo (com sucesso ou falha): o board registra. */
  private async targetResult(target: Loose): Promise<void> {
    if (this.tool === s(target.transitionTool)) {
      this.confirmPending((state) => {
        if (state.transitionPending) state.transitioned = true;
      });
    }
    // As outras leituras (busca, transições) não mudam o board.
    const isRead = this.tool === s(target.getIssueTool) && Boolean(target.source);
    if (!isRead && !target.writeTools?.[this.tool]) return;
    const r = await invokeBoard(this.project, 'result', this.io.stdin, this.io.env);
    if (!r.ok) this.log(this.msg('hooks.log.boardNotRecorded', { tool: this.payload.tool_name, error: r.error }));
  }

  private async inspection(): Promise<void> {
    this.state = readJsonFile(this.paths.state);
    if (this.state === null) return;
    this.stationId = s(this.state.station);
    this.station = this.manifest.stations?.[this.stationId];
    if (!this.station) return;
    this.inspector = s(this.station.inspector);
    if (this.tool === boardTool(this.manifest, 'verdict')) return this.verdict();
    if (this.payload.hook_event_name === 'SubagentStop') return this.subagentStop();
    if (agentName(this.payload.tool_input?.subagent_type) !== this.inspector) return;
    await this.agentReturned(batchOf(s(this.payload.tool_input?.prompt)));
  }

  /** Guarda uma entrada num mapa do estado (state.<map>.<key>), pelo id do subagente. */
  private setEntry(map: string, key: string, value: unknown): void {
    if (!isRecord(this.state[map])) this.state[map] = {};
    this.state[map][key] = value;
  }

  /**
   * Registra o resultado da inspeção, com o lote que o inspetor viu e o id dele: conta a reprovação,
   * para a estação depois de maxReturns devoluções e converte o lote aprovado para cada destino. O
   * veredito usado fica marcado, para não valer em outra inspeção.
   */
  private async complete(verdict: string, batch: string, id: string): Promise<void> {
    const rejections = Number(this.state.rejections ?? 0) + (verdict === 'REJECTED' ? 1 : 0);
    const halted = rejections > Number(this.station.maxReturns ?? 0);
    const inspection: Loose = { verdict, at: nowSeconds(), lote: batch, agentId: id, recorded: false };
    if (verdict === 'APPROVED') Object.assign(inspection, await this.rendered(batch));
    const given = givenVerdict(this.state, id);
    if (given !== null) given.used = true;
    Object.assign(this.state, { rejections, halted, inspection });
    this.saveState();
    if (halted) this.io.out(JSON.stringify({ systemMessage: this.msg('hooks.inspection.halted', { station: this.stationId, rejections }) }));
  }

  /** O lote aprovado convertido para cada destino, por código. Com marcação recusada, nada é liberado. */
  private async rendered(batch: string): Promise<Loose> {
    if (batch.trim() === '') return { renderError: `missing-batch: ${this.msg('hooks.noBatchInPrompt')}` };
    const r = await invokeBoard(this.project, 'render', JSON.stringify({ lote: batch }), this.io.env);
    return r.ok ? { rendered: r.rendered, notCovered: r.notCovered } : { renderError: s(r.error) };
  }

  /** O veredito: o código que o inspetor da estação passou à ferramenta do board, de dentro do subagente. */
  private async verdict(): Promise<void> {
    if (agentName(this.payload.agent_type) !== this.inspector) return;
    const code = s(this.payload.tool_input?.code);
    const id = agentId(this.payload.agent_id);
    // Um veredito por inspeção: vale o primeiro (o PreToolUse já recusa o segundo).
    if (!VERDICT_CODES.includes(code) || id === '' || givenVerdict(this.state, id) !== null) return;
    this.setEntry('verdicts', id, { code, at: nowSeconds(), used: false });
    const current = this.state.inspection;
    // Segundo plano: o Agent já voltou com o lote e o id deste subagente.
    if (current && s(current.agentId) === id && ['WAITING', 'NO_VERDICT'].includes(s(current.verdict))) return this.complete(code, s(current.lote), id);
    // Primeiro plano, ou o veredito chegou antes do registro do lançamento em segundo plano: fica em
    // state.verdicts até o PostToolUse do Agent, que traz o lote.
    this.saveState();
  }

  /**
   * O inspetor terminou. Sem ter chamado a ferramenta, a inspeção em segundo plano fica sem veredito. Se
   * o fim chegar antes do registro do lançamento, fica guardado, e o hook do Agent fecha sem veredito.
   */
  private async subagentStop(): Promise<void> {
    if (agentName(this.payload.agent_type) !== this.inspector) return;
    const id = agentId(this.payload.agent_id);
    if (id === '' || givenVerdict(this.state, id) !== null) return;
    const current = this.state.inspection;
    if (current && s(current.agentId) === id && s(current.verdict) === 'WAITING') return this.complete('NO_VERDICT', s(current.lote), id);
    this.setEntry('stoppedAgents', id, nowSeconds());
    this.saveState();
  }

  private async agentReturned(batch: string): Promise<void> {
    const response = this.payload.tool_response;
    if (s(response?.status) === 'async_launched') return this.agentLaunched(batch, agentId(response?.agentId));
    // Primeiro plano: vale o veredito do subagente desta chamada. Sem o id na resposta (versões do
    // Claude Code que não o mandam), vale o mais recente ainda não usado, de até 120 s; um mais velho é
    // de outra chamada. Sem veredito, a inspeção fica sem veredito: não libera e não conta como reprovação.
    let id = agentId(response?.agentId);
    let given = givenVerdict(this.state, id);
    if (id === '' && isRecord(this.state.verdicts)) [id, given] = this.latestVerdict();
    await this.complete(given !== null && !given.used ? s(given.code) : 'NO_VERDICT', batch, id);
  }

  private latestVerdict(): [string, Loose] {
    const now = nowSeconds();
    let id = '';
    let given: Loose = null;
    for (const [key, v] of Object.entries<Loose>(this.state.verdicts)) {
      if (v?.used || now - Number(v?.at ?? 0) > 120) continue;
      if (given === null || Number(v.at) >= Number(given.at)) [id, given] = [key, v];
    }
    return [id, given];
  }

  /**
   * Em segundo plano o Agent volta logo, sem o veredito: guarda o lote e o id do subagente, e o veredito
   * vem pela ferramenta, chamada por ele. Até lá, nada é gravado.
   */
  private async agentLaunched(batch: string, id: string): Promise<void> {
    if (id === '') {
      await this.complete('NO_VERDICT', batch, '');
      this.log(this.msg('hooks.log.noAgentId'));
      return;
    }
    // O veredito deste subagente chegou antes deste hook: conclui na hora.
    const given = givenVerdict(this.state, id);
    if (given !== null) return this.complete(s(given.code), batch, id);
    // Ele já terminou, sem veredito, antes deste hook.
    if (isRecord(this.state.stoppedAgents) && this.state.stoppedAgents[id] !== undefined) return this.complete('NO_VERDICT', batch, id);
    this.state.inspection = { verdict: 'WAITING', at: nowSeconds(), lote: batch, agentId: id, recorded: false };
    this.saveState();
  }
}

export async function postToolUse(io: HookIO): Promise<void> {
  await new PostToolUse(io).run();
}
