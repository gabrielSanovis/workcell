import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  batchOf,
  boardPath,
  boardTool,
  findTarget,
  formatUsd,
  givenVerdict,
  has,
  HookExit,
  type HookIO,
  invokeBoard,
  isEnforced,
  isRecord,
  list,
  type Loose,
  message,
  minutesSince,
  normalized,
  nowSeconds,
  projectDir,
  readJsonFile,
  readLocalConfig,
  readManifest,
  readPayload,
  s,
  sessionCost,
  sha256Hex,
  statePaths,
  type StatePaths,
  VERDICT_CODES,
  agentId,
  agentName,
  writeJsonFile,
} from './common.js';

/**
 * Hook PreToolUse (e UserPromptSubmit) da fábrica: início de estação, limites, permissões da máquina,
 * inspeção aprovada e carimbo. Lê só a entrada do hook, o manifest.json e o factory/local.yaml
 * (contracts/hooks.md das specs 004 e 005 do workcell).
 */

/**
 * As situações abertas de uma escrita no board, nos dois formatos: o 2 em inglês (to-push, pending) e
 * o 1 (a-subir, pendente), da fábrica antes da schemaVersion 3 (issue #53).
 */
const OPEN_STATUSES = ['to-push', 'pending', 'a-subir', 'pendente'];

interface BoardWrite {
  item: Loose;
  write: Loose;
  index: number;
  target: Loose;
  name: string;
  unpinned: string[];
}

interface MarkContext {
  write: Loose;
  items: Loose[];
  target: string;
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Um argumento que é JSON dentro de texto, lido; texto que não é JSON fica `undefined`. */
function parseInner(value: unknown): Loose {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

const isContentRule = (rule: unknown): boolean => rule === 'content' || rule === 'contentList';
const jsonRule = (rule: Loose): Loose => (isRecord(rule) ? rule.json : undefined);

function toCallObject(value: unknown): Loose {
  if (typeof value === 'string' && /^\s*\{/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

class PreToolUse {
  private payload: Loose = null;
  private project = '';
  private manifest: Loose = null;
  private paths!: StatePaths;
  private localConfig: Record<string, string> = {};
  private tool = '';
  private recordBatch = '';
  private verdictTool = '';
  /** O texto aprovado, já convertido para o destino da escrita em curso (inspection.rendered.<destino>). */
  private approved = '';
  private targetProject = '';
  private unpinned: string[] = [];

  constructor(private readonly io: HookIO) {}

  private msg(key: string, params: Record<string, unknown> = {}): string {
    return message(this.manifest, key, params);
  }

  private output(value: unknown): never {
    this.io.out(JSON.stringify(value));
    throw new HookExit();
  }

  private decision(decision: string, reason: string): never {
    this.output({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } });
  }

  private deny(reason: string): never {
    this.decision('deny', reason);
  }

  async run(): Promise<void> {
    try {
      await this.main();
    } catch (e) {
      if (e instanceof HookExit) throw e;
      const why = (e as Error).message;
      this.io.err(`${this.msg('hooks.log', { hook: 'pre-tool-use', message: why })}\n`);
      // Sem a entrada lida, não dá para saber a ferramenta: recusa, porque pode ser uma escrita.
      if (this.payload === null || s(this.payload.tool_name).startsWith('mcp__')) this.deny(this.msg('hooks.write.hookError', { error: why }));
    }
  }

  private async main(): Promise<void> {
    this.payload = readPayload(this.io);
    if (this.payload === null) return;
    this.project = projectDir(this.io, this.payload);
    this.manifest = readManifest(this.project);
    if (this.manifest === null) return;
    this.recordBatch = boardTool(this.manifest, 'record_batch');
    this.verdictTool = boardTool(this.manifest, 'verdict');
    this.paths = statePaths(this.project, this.payload.session_id);
    this.localConfig = readLocalConfig(join(this.project, 'factory/local.yaml'));

    if (this.payload.hook_event_name === 'UserPromptSubmit') return this.userPrompt();
    this.tool = s(this.payload.tool_name);
    const state = readJsonFile(this.paths.state);
    if (this.tool === 'Skill') return this.skill(state);
    if (state !== null) this.checkLimits(state);
    if (this.tool === this.recordBatch) this.approveBoardBatch(state);
    if (this.tool === this.verdictTool) this.approveVerdict(state);
    await this.targetWrite(state);
  }

  /** Estação chamada pela pessoa com /factory-<estação>, e as linhas de comando do board. */
  private async userPrompt(): Promise<void> {
    const prompt = s(this.payload.prompt);
    const m = /^\s*\/factory-([a-z0-9-]+)/i.exec(prompt);
    if (m) this.startStation(m[1]!);
    await this.boardCommands(prompt);
  }

  private startStation(id: string): void {
    const station = this.manifest.stations?.[id];
    if (!station) return;
    writeJsonFile(this.paths.state, { station: id, machine: s(station.machine), startedAt: nowSeconds(), costAtStart: sessionCost(this.paths.cost), transitioned: false });
  }

  /**
   * Estação chamada pelo modelo com a ferramenta Skill. Com uma estação ativa, o modelo não zera o que
   * ela acumulou: chamar a mesma estação de novo mantém o estado, e trocar de estação, ou recomeçar
   * depois de parar por reprovações ou por limite, só a pessoa faz, digitando /factory-<estação>. O
   * /factory (board) não é estação: o padrão exige o hífen depois de "factory".
   */
  private skill(state: Loose): void {
    const m = /^(?:[^:]+:)?factory-([a-z0-9-]+)$/i.exec(s(this.payload.tool_input?.skill));
    if (!m) return;
    const id = m[1]!;
    if (state === null) return this.startStation(id);
    const active = s(state.station);
    if (state.halted) this.deny(this.msg('hooks.skill.halted', { station: active }));
    this.checkLimits(state);
    if (active !== id) this.deny(this.msg('hooks.skill.otherActive', { active, station: id }));
  }

  private limit(id: string, key: string): number | null {
    const own = this.manifest.limits?.stations?.[id];
    if (own?.[key] !== undefined && own?.[key] !== null) return Number(own[key]);
    const all = this.manifest.limits?.[key];
    return all === undefined || all === null ? null : Number(all);
  }

  private enforced(): boolean {
    return isEnforced(this.manifest, this.localConfig, this.io.env);
  }

  private checkLimits(state: Loose): void {
    if (!this.enforced()) return;
    const id = s(state.station);
    const howTo = this.msg('hooks.limits.howTo');
    const minutes = minutesSince(state.startedAt);
    const maxMinutes = this.limit(id, 'minutesPerRun');
    if (maxMinutes !== null && minutes > maxMinutes) this.deny(this.msg('hooks.limits.minutes', { station: id, max: maxMinutes, minutes, howTo }));
    const spent = sessionCost(this.paths.cost) - Number(state.costAtStart ?? 0);
    const maxUsd = this.limit(id, 'usdPerRun');
    if (maxUsd !== null && spent > maxUsd) {
      this.deny(this.msg('hooks.limits.usd', { station: id, max: formatUsd(this.manifest, maxUsd), spent: formatUsd(this.manifest, spent), howTo }));
    }
  }

  /** O texto está no lote que o inspetor aprovou, convertido para este destino (espaços não contam). */
  private inBatch(text: string): boolean {
    const n = normalized(text);
    return n === '' || this.approved.includes(n);
  }

  private checkContent(value: unknown, name: string): string {
    for (const item of list(value)) {
      if (this.inBatch(s(item))) continue;
      return this.msg(this.approved === '' ? 'hooks.arg.noBatchText' : 'hooks.arg.notInBatch', { name });
    }
    return '';
  }

  private checkKeyRule(value: unknown, rule: string, name: string): string {
    const project = this.targetProject;
    if (rule === 'issueKey') {
      if (new RegExp(`^${escapeRegex(project)}-\\d+$`).test(s(value))) return '';
      return this.msg('hooks.arg.notIssue', { name, value: s(value), project });
    }
    if (rule === 'projectKey') return s(value) === project ? '' : this.msg('hooks.arg.notProject', { name, value: s(value), project });
    return this.msg('hooks.arg.noRule', { name });
  }

  /** Confere um argumento pela regra do adaptador; devolve o motivo da recusa ou ''. */
  private checkArg(value: unknown, rule: Loose, name: string): string {
    if (!has(value) || value === '') return '';
    if (typeof rule === 'string') return this.checkTextRule(value, rule, name);
    if (has(rule?.oneOf)) {
      const options = list(rule.oneOf).map(s);
      return options.includes(s(value)) ? '' : this.msg('hooks.arg.oneOf', { name, value: s(value), options: options.join(', ') });
    }
    if (has(jsonRule(rule))) return this.checkJsonArg(value, rule.json, name);
    return this.msg('hooks.arg.noRule', { name });
  }

  private checkTextRule(value: unknown, rule: string, name: string): string {
    if (rule === 'free') return '';
    if (isContentRule(rule)) return this.checkContent(value, name);
    return this.checkKeyRule(value, rule, name);
  }

  /** Um argumento que é um objeto JSON (ou JSON dentro de texto), conferido campo a campo. */
  private checkJsonArg(value: unknown, rules: Loose, name: string): string {
    if (typeof value !== 'string') return this.checkArgs(value, rules, `${name}.`);
    try {
      return this.checkArgs(JSON.parse(value), rules, `${name}.`);
    } catch {
      return this.msg('hooks.arg.invalidJson', { name });
    }
  }

  /** Fechado por padrão: todo argumento da escrita precisa de uma regra no adaptador. */
  private checkArgs(obj: Loose, rules: Loose, prefix: string): string {
    if (obj === undefined || obj === null) return '';
    if (!isRecord(obj)) return this.msg('hooks.arg.invalidJson', { name: prefix.replace(/\.$/, '') || 'tool_input' });
    for (const [key, value] of Object.entries(obj)) {
      const name = `${prefix}${key}`;
      const rule = isRecord(rules) ? rules[key] : undefined;
      if (rule === undefined || rule === null) return this.msg('hooks.arg.unexpected', { name });
      const why = this.checkArg(value, rule, name);
      if (why !== '') return why;
    }
    return '';
  }

  /** A última inspeção da estação aprovou o lote, e a fábrica o converteu (FR-013, FR-014). */
  private verdictRefusal(state: Loose, station: Loose): string {
    const id = s(state.station);
    const inspector = s(station?.inspector);
    if (state.halted) return this.msg('hooks.verdict.halted', { station: id, rejections: state.rejections });
    const verdict = s(state.inspection?.verdict);
    if (verdict !== 'APPROVED') return this.notApproved(verdict, id, inspector);
    const renderError = s(state.inspection?.renderError);
    if (renderError.startsWith('node-')) return this.msg('hooks.verdict.nodeOld');
    if (renderError !== '') return this.msg('hooks.verdict.renderError', { error: renderError, inspector });
    return '';
  }

  private notApproved(verdict: string, station: string, inspector: string): string {
    if (verdict === 'WAITING') return this.msg('hooks.verdict.waiting', { inspector, station, verdictTool: this.verdictTool });
    let why = this.msg('hooks.verdict.why.pending');
    if (verdict === 'REJECTED') why = this.msg('hooks.verdict.why.rejected');
    if (verdict === 'NO_VERDICT') why = this.msg('hooks.verdict.why.noVerdict', { verdictTool: this.verdictTool });
    return this.msg('hooks.verdict.notApproved', { station, why, inspector });
  }

  /** A máquina da estação pode usar a ferramenta; devolve o motivo da recusa, ou ''. */
  private toolRefusal(id: string, station: Loose): string {
    const tools = list(station?.tools).map(s);
    if (station && tools.includes(this.tool)) return '';
    const allowed = tools.join(', ') || this.msg('hooks.write.noWrites');
    return this.msg('hooks.write.toolNotAllowed', { machine: station?.machine, station: id, tool: this.tool, allowed });
  }

  /**
   * A escrita é da estação ativa: a máquina pode usar a ferramenta, o lote passou pela inspeção, já
   * está no board, e o conteúdo é o aprovado (FR-013). Devolve o motivo da recusa, ou ''.
   */
  private stationRefusal(state: Loose, toolInput: Loose, write: Loose, targetName: string): string {
    if (state === null) return this.msg('hooks.write.noStation');
    const id = s(state.station);
    const station = this.manifest.stations?.[id];
    const why = this.toolRefusal(id, station) || this.verdictRefusal(state, station);
    if (why !== '') return why;
    if (!state.inspection?.recorded) return this.msg('hooks.write.recordFirst', { recordBatch: this.recordBatch });
    this.approved = s(state.inspection?.rendered?.[targetName]);
    const mismatch = this.checkArgs(toolInput, write.args, '');
    if (mismatch !== '') return this.msg('hooks.write.mismatch', { inspector: station.inspector, why: mismatch, recordBatch: this.recordBatch });
    return '';
  }

  /**
   * O valor esperado de um argumento da chamada guardada. As marcas que o record_batch deixa: a chave
   * de um item criado no mesmo lote (o board a guardou quando a criação voltou) ou o id da transição,
   * que só o destino sabe. Devolve `null` quando o hook não tem como conferir.
   */
  private resolveMark(expected: string, ctx: MarkContext): string | null {
    const m = /^<chave de (.+) no \S+>$/.exec(expected);
    if (m) {
      const ref = m[1]!;
      for (const other of ctx.items) {
        if (s(other.ref) !== ref && s(other.id) !== ref) continue;
        if (!list(other.writes).some((w) => s(w?.at) === s(ctx.write.at))) continue;
        const key = s(other.keys?.[ctx.target]);
        if (key !== '') return key;
      }
      return null;
    }
    return /^<[^>]*>$/.test(expected) ? null : expected;
  }

  /**
   * Os argumentos que não são texto (chaves, projeto, tipo, pai, link, transição) são os da chamada
   * que o board guardou, e nenhum falta ou sobra: o aval vale só para aquele item e destino (FR-028).
   * O que o hook não confere (marca ainda sem chave, id da transição) vai para `unpinned`.
   */
  private sameCall(actual: Loose, expected: Loose, rules: Loose, prefix: string, ctx: MarkContext): boolean {
    if (!isRecord(actual) || !isRecord(expected)) return false;
    for (const name of new Set([...Object.keys(actual), ...Object.keys(expected)])) {
      if (!this.sameArg(actual[name], expected[name], isRecord(rules) ? rules[name] : undefined, `${prefix}${name}`, ctx)) return false;
    }
    return true;
  }

  private sameArg(a: Loose, e: Loose, rule: Loose, name: string, ctx: MarkContext): boolean {
    if (a === undefined || a === null || e === undefined || e === null) return false;
    if (isContentRule(rule)) return true;
    if (has(jsonRule(rule))) return this.sameCall(toCallObject(a), toCallObject(e), rule.json, `${name}.`, ctx);
    const want = this.resolveMark(s(e), ctx);
    if (want === null) {
      this.unpinned.push(name);
      return true;
    }
    return s(a) === want;
  }

  private boardItems(): Loose[] {
    const dir = join(boardPath(this.manifest, this.io.env), 'items');
    let names: string[];
    try {
      names = readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
    return names.map((f) => readJsonFile(join(dir, f))).filter((item) => item !== null);
  }

  /**
   * Uma escrita a subir ou pendente no board, para este destino, com o mesmo conteúdo e os mesmos
   * argumentos desta chamada (contracts/hooks.md). É assim que se sobe fora da estação o que ficou no
   * board. Olha todos os itens: a chave da chamada pode ser a do pai (subtarefa) ou a de um link.
   */
  private findBoardWrite(toolInput: Loose, write: Loose, targetName: string): BoardWrite | null {
    const items = this.boardItems();
    for (const item of items) {
      const writes = list(item.writes);
      for (let i = 0; i < writes.length; i++) {
        const found = this.matchBoardWrite(toolInput, write, targetName, { item, items, w: writes[i], index: i });
        if (found) return found;
      }
    }
    return null;
  }

  /** Uma escrita ainda aberta no board, para esta ferramenta. */
  private isOpenCall(tw: Loose): boolean {
    return Boolean(tw) && OPEN_STATUSES.includes(s(tw.status)) && s(tw.call?.tool) === this.tool;
  }

  private matchBoardWrite(toolInput: Loose, write: Loose, targetName: string, at: { item: Loose; items: Loose[]; w: Loose; index: number }): BoardWrite | null {
    const tw = at.w?.targets?.[targetName];
    if (!this.isOpenCall(tw)) return null;
    this.approved = Object.values<Loose>(tw.fields ?? {})
      .flatMap(list)
      .map((text) => normalized(s(text)))
      .join('\n');
    if (this.checkArgs(toolInput, write.args, '') !== '') return null;
    this.unpinned = [];
    if (!this.sameCall(toolInput, tw.call?.args, write.args, '', { write: at.w, items: at.items, target: targetName })) return null;
    return { item: at.item, write: at.w, index: at.index, target: tw, name: targetName, unpinned: [...this.unpinned] };
  }

  /** Os textos de conteúdo da chamada (sem o carimbo): o aval do board prende os hashes deles (FR-028). */
  private contentTexts(obj: Loose, rules: Loose): string[] {
    if (!isRecord(obj)) return [];
    const texts: string[] = [];
    for (const [key, value] of Object.entries(obj)) {
      const rule = isRecord(rules) ? rules[key] : undefined;
      if (rule === 'content' && s(value) !== '') texts.push(s(value));
      else if (has(jsonRule(rule))) texts.push(...this.contentTexts(parseInner(value), rule.json));
    }
    return texts;
  }

  /** O aval do board vale se não foi usado e cobre o texto desta chamada; senão, a pessoa confirma. */
  private boardApproval(found: BoardWrite, toolInput: Loose, write: Loose): boolean {
    const approval = found.target.approval;
    if (!approval || approval.used) return false;
    const hashes = list(approval.hashes).map(s);
    return this.contentTexts(toolInput, write.args).every((text) => hashes.includes(sha256Hex(text)));
  }

  /**
   * Gasta o aval do board antes de liberar a chamada: ele libera uma chamada só, mesmo se o registro do
   * resultado falhar depois. Sem conseguir gastar (board ocupado, aval já usado), a pessoa confirma.
   */
  private async reserve(found: BoardWrite): Promise<boolean> {
    const json = JSON.stringify({ item: s(found.item.id), target: found.name, write: found.index, hashes: list(found.target.approval?.hashes) });
    const r = await invokeBoard(this.project, 'reserve', json, this.io.env);
    return Boolean(r.ok && r.reserved);
  }

  private machineLabel(stationId: string): string {
    const st = this.manifest.stations?.[stationId];
    return st ? ` · máquina ${s(st.machine)}@${s(st.version)} · ${s(st.model)} ${s(st.effort)}` : '';
  }

  /**
   * Sobe do board uma escrita que já passou pela inspeção (FR-027 a FR-029): com aval do board válido,
   * sem pergunta; sem ele, a pessoa confirma na conversa. O que o hook não confere na chamada (o id da
   * transição, a chave de um item que ainda não voltou) também pede a confirmação.
   */
  private async approveBoardWrite(found: BoardWrite, toolInput: Loose, write: Loose, target: Loose): Promise<never> {
    const person = s(this.localConfig.person);
    if (person === '') this.deny(this.msg('hooks.write.noPerson'));
    const stationId = s(found.write.station);
    const byBoard = this.boardApproval(found, toolInput, write) && found.unpinned.length === 0 && (await this.reserve(found));
    const who = byBoard ? `aval de ${s(found.target.approval.by)} (board)` : `aval de ${person} (conversa)`;
    const stamp = `fábrica ${s(this.manifest.factory)} · estação ${stationId}${this.machineLabel(stationId)} · ${who}`;
    if (!this.addStamp(toolInput, write, s(target.stampFormat).replaceAll('{stamp}', stamp))) this.deny(this.msg('hooks.write.noStampField', { field: write.textField }));
    const item = s(found.item.id);
    let notes = '';
    if (found.item.changedAtSource) notes += ` ${this.msg('hooks.board.changedAtSource')}`;
    if (found.unpinned.length > 0) notes += ` ${this.msg('hooks.board.unpinned', { args: found.unpinned.join(', ') })}`;
    const factory = this.manifest.factory;
    const reason = byBoard
      ? this.msg('hooks.board.allow', { factory, item, by: found.target.approval.by, stamp })
      : this.msg('hooks.board.ask', { factory, item, notes, stamp });
    this.output({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: byBoard ? 'allow' : 'ask', permissionDecisionReason: reason, updatedInput: toolInput } });
  }

  /**
   * Linhas de comando do board na mensagem da pessoa (aprovar, retirar o aval, informar a chave): o
   * board grava, e o resultado de cada linha volta como contexto (R10). O modelo não escreve mensagens
   * da pessoa; chamar o board.mjs direto pelo Bash ou editar os arquivos do board é barrado pelas
   * regras permissions.deny do settings.json gerado.
   */
  private async boardCommands(prompt: string): Promise<void> {
    if (!/^\s*(Aprovo subir|Retiro o aval de|Sincronizei à mão)\s/im.test(prompt)) return;
    const r = await invokeBoard(this.project, 'command', JSON.stringify({ prompt, person: s(this.localConfig.person) }), this.io.env);
    const lines = r.ok
      ? list(r.results).map((res) => `- ${this.msg(res.ok ? 'hooks.board.lineRecorded' : 'hooks.board.lineRefused')} (${s(res.line).trim()}): ${s(res.message)}`)
      : [`- ${this.msg('hooks.board.noLineRecorded', { error: r.error })}`];
    const context = `${this.msg('hooks.board.commandsContext')}\n${lines.join('\n')}`;
    this.io.out(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }));
  }

  /**
   * O board só recebe o lote da estação ativa, igual ao que o inspetor aprovou; aí não há pergunta,
   * porque gravar no board local não sai do computador (Princípio II, FR-020). O PostToolUse marca
   * recorded quando o board responde que gravou.
   */
  private approveBoardBatch(state: Loose): never {
    if (state === null) this.deny(this.msg('hooks.batch.noStation'));
    const id = s(state.station);
    const station = this.manifest.stations?.[id];
    const why = this.verdictRefusal(state, station);
    if (why !== '') this.deny(why);
    const input = this.payload.tool_input ?? {};
    const sent = s(input.lote);
    const body = batchOf(sent) || sent;
    if (s(input.station) !== id) this.deny(this.msg('hooks.batch.wrongStation', { station: id, sent: input.station }));
    if (normalized(body) !== normalized(s(state.inspection?.lote))) this.deny(this.msg('hooks.batch.notApproved', { inspector: station?.inspector }));
    this.decision('allow', this.msg('hooks.batch.allow', { factory: this.manifest.factory, station: id }));
  }

  /**
   * O veredito é do inspetor da estação ativa, de dentro do subagente, com um dos códigos e uma vez
   * por inspeção (issue #37). O PostToolUse registra o código; aqui não se grava nada.
   */
  private approveVerdict(state: Loose): never {
    if (state === null) this.deny(this.msg('hooks.verdictTool.noStation'));
    const id = s(state.station);
    const inspector = s(this.manifest.stations?.[id]?.inspector);
    const subagent = agentId(this.payload.agent_id);
    if (agentName(this.payload.agent_type) !== inspector || subagent === '') this.deny(this.msg('hooks.verdictTool.notInspector', { inspector, station: id }));
    this.checkVerdictCode(this.payload.tool_input ?? {});
    if (givenVerdict(state, subagent) !== null) this.deny(this.msg('hooks.verdictTool.alreadyGiven'));
    this.decision('allow', this.msg('hooks.verdictTool.allow', { factory: this.manifest.factory, station: id }));
  }

  /** O código é APPROVED ou REJECTED, e REJECTED traz ao menos um motivo. */
  private checkVerdictCode(input: Loose): void {
    const code = s(input.code);
    if (!VERDICT_CODES.includes(code)) this.deny(this.msg('hooks.verdictTool.badCode', { code }));
    const reasons = list(input.reasons).filter((r) => s(r).trim() !== '');
    if (code === 'REJECTED' && reasons.length === 0) this.deny(this.msg('hooks.verdictTool.noReasons'));
  }

  /** Acrescenta o carimbo ao campo de texto da ferramenta; devolve `false` quando não há onde pôr. */
  private addStamp(toolInput: Loose, write: Loose, stamp: string): boolean {
    const field = s(write.textField);
    if (field === '' || !isRecord(toolInput)) return false;
    if (write.jsonContainer) return this.addStampInJson(toolInput, field, stamp);
    const current = s(toolInput[field]);
    toolInput[field] = current === '' ? stamp.trimStart() : current + stamp;
    return true;
  }

  private addStampInJson(toolInput: Loose, field: string, stamp: string): boolean {
    const dot = field.indexOf('.');
    if (dot < 0) return false;
    const container = field.slice(0, dot);
    const leaf = field.slice(dot + 1);
    const raw = toolInput[container];
    const isText = typeof raw === 'string';
    const fields = isText ? toCallObject(raw) : raw;
    if (!isRecord(fields) || s(fields[leaf]) === '') return false;
    fields[leaf] = s(fields[leaf]) + stamp;
    if (isText) toolInput[container] = JSON.stringify(fields);
    return true;
  }

  /** Uma ferramenta de um destino externo: leitura conhecida passa; escrita, pela estação ou pelo board. */
  private async targetWrite(state: Loose): Promise<void> {
    const found = findTarget(this.manifest, this.tool);
    if (found === null) return;
    const write = found.target.writeTools?.[this.tool];
    if (!write) {
      // Fechado por padrão no servidor do destino: o que não é leitura conhecida nem escrita da
      // fábrica (uma escrita que o ENABLED_TOOLS libere depois, por exemplo) não passa.
      const rest = this.tool.slice(`mcp__${s(found.target.mcpServer)}__`.length);
      if (!new RegExp(s(found.target.readToolPattern), 'i').test(rest)) this.deny(this.msg('hooks.write.unknownTool', { tool: this.tool, target: found.target.displayName }));
      return;
    }
    this.targetProject = s(found.target.project);
    const person = s(this.localConfig.person);
    if (person === '' && state !== null) this.deny(this.msg('hooks.write.noPerson'));
    // A escrita é da estação ativa, ou sobe do board uma escrita já aprovada pela inspeção.
    const toolInput = this.payload.tool_input;
    const refusal = this.stationRefusal(state, toolInput, write, found.name);
    if (refusal !== '') {
      const fromBoard = this.findBoardWrite(toolInput, write, found.name);
      if (fromBoard === null) this.deny(refusal);
      await this.approveBoardWrite(fromBoard, toolInput, write, found.target);
    }
    this.stationWrite(state, toolInput, write, found.target, person);
  }

  private stationWrite(state: Loose, toolInput: Loose, write: Loose, target: Loose, person: string): never {
    const id = s(state.station);
    const station = this.manifest.stations[id];
    const stamp = `fábrica ${s(this.manifest.factory)} · estação ${id} · máquina ${s(station.machine)}@${s(station.version)} · ${s(station.model)} ${s(station.effort)} · aval de ${person} (conversa)`;
    if (!this.addStamp(toolInput, write, s(target.stampFormat).replaceAll('{stamp}', stamp))) this.deny(this.msg('hooks.write.noStampField', { field: write.textField }));
    if (this.tool === s(target.transitionTool)) {
      // Só pendente: a transição pode ser recusada na caixa de confirmação. O PostToolUse confirma.
      state.transitionPending = true;
      writeJsonFile(this.paths.state, state);
    }
    const out: Loose = {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: this.msg('hooks.write.ask', { factory: this.manifest.factory, stamp }), updatedInput: toolInput },
    };
    // A linha de status é quem grava o custo da sessão; sem ela, o limite de US$ não vale.
    if (this.enforced() && this.limit(id, 'usdPerRun') !== null && !existsSync(this.paths.cost)) out.systemMessage = this.msg('hooks.write.costNotMeasured', { station: id });
    this.output(out);
  }
}

export async function preToolUse(io: HookIO): Promise<void> {
  await new PreToolUse(io).run();
}
