import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MIN_NODE_MAJOR } from '../board/hook-commands.js';
import { sha256Text } from '../util/hash.js';
import { boardPath, type HookIO, isEnforced, isRecord, list, type Loose, message, projectDir, readJsonFile, readLocalConfig, readManifest, readPayload, s } from './common.js';

/**
 * Hook SessionStart da fábrica: confere se o computador está com a fábrica da main, se a variável da
 * chave do servidor MCP existe, se os gerados batem com o lockfile, e avisa estação depreciada e
 * limites desligados. Nunca bloqueia a sessão (FR-023, FR-024a, FR-002f, FR-034, contracts/hooks.md).
 *
 * Com FACTORY_DOCTOR=1 (o `workcell doctor`), imprime as checagens em JSON e não atualiza o clone.
 */

const FACTORY_PATHS = ['factory', '.claude', 'docs/agents', '.mcp.json', 'CLAUDE.md'];
const MAIN_BRANCH = 'main';
/**
 * Em alguns servidores git, o Git Credential Manager leva de 8 a 10 s para autenticar cada fetch
 * (medido num projeto real); 15 s dá folga sem prender a sessão para sempre quando não há rede.
 */
const FETCH_TIMEOUT_SECONDS = 15;

/** O que a linha de status da fábrica chama: só ela grava o custo da sessão. */
export const STATUSLINE_MARK = '.claude/factory/hooks.mjs';

export interface Check {
  /** error (precisa corrigir) ou warn (só para saber). */
  level: 'error' | 'warn';
  code: string;
  /** O arquivo ou a parte a olhar. */
  where: string;
  message: string;
}

interface GitResult {
  code: number;
  out: string;
  err: string;
}

/** A pasta do usuário, como o `$HOME` do PowerShell: no Windows, o perfil; fora dele, o HOME. */
const userHome = (env: NodeJS.ProcessEnv): string => (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();

/** Se o Node é mais antigo que o mínimo do board e das estações (spec 005, R7). */
export function nodeTooOld(version: string): boolean {
  const m = /^v?(\d+)\./.exec(version);
  return m !== null && Number(m[1]) < MIN_NODE_MAJOR;
}

/** Os gerados e as cópias das skills de pacote, com o hash que o lockfile guarda. */
function expectedHashes(lock: Loose): Record<string, string> {
  const expected: Record<string, string> = {};
  for (const [path, hash] of Object.entries(lock.generated ?? {})) expected[path] = s(hash);
  for (const pack of Object.values<Loose>(lock.packs ?? {})) {
    for (const [path, hash] of Object.entries(pack?.files ?? {})) expected[`.claude/skills/${path}`] = s(hash);
  }
  return expected;
}

class SessionStart {
  private readonly issues: Check[] = [];
  private readonly notes: string[] = [];
  private readonly doctor: boolean;
  private project = '';
  private manifest: Loose = null;
  private localConfig: Record<string, string> = {};

  constructor(
    private readonly io: HookIO,
    private readonly nodeVersion: string,
  ) {
    this.doctor = io.env.FACTORY_DOCTOR === '1';
  }

  private msg(key: string, params: Record<string, unknown> = {}): string {
    return message(this.manifest, key, params);
  }

  private add(level: Check['level'], code: string, where: string, text: string): void {
    this.issues.push({ level, code, where, message: text });
  }

  /** git com tempo máximo e sem pedir credencial: o início da sessão não pode ficar esperando. */
  private git(args: string[], timeoutMs = 5000): GitResult | null {
    const r = spawnSync('git', args, {
      cwd: this.project,
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      env: { ...this.io.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    if (r.error || r.status === null) return null;
    return { code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
  }

  private gitOk(args: string[], timeoutMs?: number): GitResult | null {
    const r = this.git(args, timeoutMs);
    return r !== null && r.code === 0 ? r : null;
  }

  /** Clone atrás da main nos caminhos da fábrica (R9). Quem usa o clone do instalador recebe a atualização. */
  private checkUpToDate(): void {
    if (!this.gitOk(['rev-parse', '--is-inside-work-tree']) || !this.gitOk(['remote', 'get-url', 'origin'])) return;
    const fetch = this.git(['fetch', '--quiet', 'origin', MAIN_BRANCH], FETCH_TIMEOUT_SECONDS * 1000);
    if (fetch === null || fetch.code !== 0) return this.fetchFailed(fetch);
    const behind = this.gitOk(['rev-list', '--count', `HEAD..origin/${MAIN_BRANCH}`, '--', ...FACTORY_PATHS]);
    const count = behind ? Number(behind.out) : 0;
    if (!count) return;
    if (this.localConfig.role !== 'reader') return this.add('error', 'factory-outdated', 'git', this.msg('hooks.session.behind', { count, branch: MAIN_BRANCH }));
    this.updateReader(count);
  }

  private fetchFailed(fetch: GitResult | null): void {
    const relogin = this.msg('hooks.session.relogin');
    if (fetch === null) return this.add('warn', 'offline', 'git', this.msg('hooks.session.gitTimeout', { seconds: FETCH_TIMEOUT_SECONDS, relogin }));
    if (/Cannot prompt|could not read (Username|Password)|Authentication failed|terminal prompts disabled/i.test(fetch.err)) {
      return this.add('warn', 'git-not-logged-in', 'git', this.msg('hooks.session.noLogin', { branch: MAIN_BRANCH, relogin }));
    }
    this.add('warn', 'offline', 'git', this.msg('hooks.session.noNetwork', { branch: MAIN_BRANCH }));
  }

  /** O clone do instalador (role: reader) atualiza sozinho, só com a árvore limpa e na main. */
  private updateReader(count: number): void {
    const params = { count, branch: MAIN_BRANCH };
    const dirty = this.gitOk(['status', '--porcelain']);
    const branch = this.git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (!dirty || dirty.out !== '' || branch?.out !== MAIN_BRANCH) return this.add('error', 'local-changes', 'git', this.msg('hooks.session.localChanges', params));
    if (this.doctor) return this.add('error', 'factory-outdated', 'git', this.msg('hooks.session.behindDoctor', params));
    if (this.gitOk(['pull', '--ff-only', '--quiet', 'origin', MAIN_BRANCH], 30_000)) this.notes.push(this.msg('hooks.session.updated', params));
    else this.add('error', 'update-failed', 'git', this.msg('hooks.session.updateFailed', params));
  }

  private checkLockfile(): void {
    const lock = readJsonFile(join(this.project, 'factory/factory.lock.json'));
    if (lock === null) return this.add('error', 'missing-lockfile', 'factory/factory.lock.json', this.msg('hooks.session.lockMissing'));
    const expected = expectedHashes(lock);
    const differ = Object.keys(expected).filter((path) => {
      const full = join(this.project, path);
      return !existsSync(full) || sha256Text(readFileSync(full)) !== expected[path];
    });
    if (differ.length === 0) return;
    let shown = differ.slice(0, 3).join(', ');
    if (differ.length > 3) shown = this.msg('hooks.session.andMore', { shown, count: differ.length - 3 });
    this.add('error', 'generated-mismatch', 'factory/factory.lock.json', this.msg('hooks.session.generatedDiffers', { files: shown }));
  }

  private readConfig(path: string): Loose {
    try {
      return readJsonFile(path);
    } catch {
      return null;
    }
  }

  /** Só a linha de status da fábrica grava o custo da sessão. Se o projeto tem outra, o limite de US$ não vale. */
  private checkCostMeasured(): void {
    if (!isEnforced(this.manifest, this.localConfig, this.io.env) || this.manifest.limits?.usdPerRun === undefined || this.manifest.limits?.usdPerRun === null) return;
    const settings = this.readConfig(join(this.project, '.claude/settings.json'));
    if (!s(settings?.statusLine?.command).includes(STATUSLINE_MARK)) this.add('warn', 'cost-not-measured', '.claude/settings.json', this.msg('hooks.session.costNotMeasured'));
  }

  /** Os grupos de servidores MCP do projeto (.mcp.json) e do usuário (~/.claude.json), com onde estão. */
  private serverGroups(): { where: string; servers: Record<string, Loose> }[] {
    const sources = [
      { where: '.mcp.json', path: join(this.project, '.mcp.json') },
      { where: '~/.claude.json', path: join(userHome(this.io.env), '.claude.json') },
    ];
    return sources.flatMap(({ where, path }) => {
      const config = this.readConfig(path);
      if (!isRecord(config)) return [];
      const groups = [config.mcpServers, ...Object.values<Loose>(config.projects ?? {}).map((p) => p?.mcpServers)];
      return groups.filter(isRecord).map((servers) => ({ where, servers }));
    });
  }

  /**
   * Outro servidor MCP apontando para o mesmo tracker fica fora dos hooks da fábrica (o matcher só vê o
   * servidor configurado): as escritas por ele saem sem estação, inspeção nem carimbo.
   */
  private checkOtherServers(groups: { where: string; servers: Record<string, Loose> }[]): void {
    for (const target of Object.values<Loose>(this.manifest.targets ?? {})) {
      const url = s(target?.mcpUrl);
      if (url === '') continue;
      for (const { where, servers } of groups) {
        for (const [name, server] of Object.entries(servers)) {
          if (name !== s(target.mcpServer) && s(server?.url) === url) {
            this.add('warn', 'other-tracker-server', where, this.msg('hooks.session.otherServer', { server: name, where, target: target.mcpServer }));
          }
        }
      }
    }
  }

  /** Cada destino precisa do servidor MCP dele configurado: sem ele, nada sobe e a leitura da origem falha. */
  private checkTargetServers(groups: { where: string; servers: Record<string, Loose> }[]): void {
    const known = new Set(groups.flatMap((g) => Object.keys(g.servers)));
    for (const [name, target] of Object.entries<Loose>(this.manifest.targets ?? {})) {
      const server = s(target?.mcpServer);
      if (!known.has(server)) this.add('warn', 'target-without-server', '.mcp.json', this.msg('hooks.session.targetNoServer', { target: name, server }));
    }
  }

  /**
   * Node 24 ou mais novo: o board e a conversão do lote rodam nele (spec 005, R7). O hook já roda no
   * Node; sem ele, nem começa, e a escrita no destino é recusada pelo `onFailure` do provedor.
   */
  private checkNode(version: string): void {
    if (!nodeTooOld(version)) return;
    const howTo = this.msg('hooks.session.nodeHowTo');
    this.add('warn', 'node-outdated', this.msg('hooks.where.computer'), this.msg('hooks.session.nodeOld', { version, howTo }));
  }

  /** Board num formato mais novo do que o bundle desta fábrica conhece: ele abre só para leitura. */
  private checkBoard(): void {
    const info = this.readConfig(join(boardPath(this.manifest, this.io.env), 'board.json'));
    const known = Number(this.manifest.board?.maxFormat ?? this.manifest.board?.format);
    if (info !== null && Number(info?.format) > known) this.add('warn', 'board-outdated', this.msg('hooks.where.board'), this.msg('hooks.session.boardNewer', { format: info.format }));
  }

  private checkEnvironment(): void {
    const keyEnv = s(this.manifest.keyEnv);
    if (keyEnv !== '' && !this.io.env[keyEnv]) this.add('error', 'key-env-unset', this.msg('hooks.where.env'), this.msg('hooks.session.keyMissing', { env: keyEnv }));
    this.checkNode(this.nodeVersion);
    this.checkBoard();
    const groups = this.serverGroups();
    this.checkTargetServers(groups);
    if (s(this.localConfig.person) === '') this.add('error', 'missing-name', 'factory/local.yaml', this.msg('hooks.session.noPerson'));
    if (!isEnforced(this.manifest, this.localConfig, this.io.env)) this.add('warn', 'limits-disabled', 'factory/local.yaml', this.msg('hooks.session.limitsOff'));
    this.checkCostMeasured();
    this.checkOtherServers(groups);
    for (const d of list(this.manifest.deprecated)) {
      const replaced = d.replacedBy ? this.msg('hooks.session.replacedBy', { station: d.replacedBy }) : '';
      this.add('warn', 'deprecated-station', '.claude/factory/manifest.json', this.msg('hooks.session.deprecated', { station: d.station, since: d.since, removedIn: d.removedIn, replaced, reason: d.reason }));
    }
  }

  run(): void {
    const payload = readPayload(this.io);
    this.project = projectDir(this.io, payload);
    this.manifest = readManifest(this.project);
    if (this.manifest === null) return;
    this.localConfig = readLocalConfig(join(this.project, 'factory/local.yaml'));
    this.checkUpToDate();
    this.checkLockfile();
    this.checkEnvironment();
    if (this.doctor) {
      this.io.out(JSON.stringify({ factory: this.manifest.factory, checks: this.issues, notes: this.notes }));
      return;
    }
    this.io.out(JSON.stringify({ systemMessage: this.summary(), hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: this.context() } }));
  }

  private summary(): string {
    const head = this.msg('hooks.session.head', { factory: this.manifest.factory, preset: `${s(this.manifest.preset?.name)}@${s(this.manifest.preset?.version)}` });
    if (this.issues.length === 0) {
      return this.notes.length > 0 ? this.msg('hooks.session.notes', { head, notes: this.notes.join('; ') }) : this.msg('hooks.session.ready', { head });
    }
    const lines = [...this.notes, ...this.issues.map((i) => i.message)].map((l) => `- ${l}`);
    return `${this.msg('hooks.session.warnings', { head, count: this.issues.length })}\n${lines.join('\n')}`;
  }

  private context(): string {
    const summary = this.summary();
    return this.issues.some((i) => i.code === 'missing-name') ? `${summary}\n${this.msg('hooks.session.askName')}` : summary;
  }
}

/** O início de sessão; `nodeVersion` é a do Node que roda o hook (os testes passam outra). */
export function sessionStart(io: HookIO, nodeVersion = process.version): void {
  new SessionStart(io, nodeVersion).run();
}
