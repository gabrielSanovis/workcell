import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { adapterFile, BoardConfigError, readTargetAdapter } from '../board/config.js';
import type { ManifestTarget } from '../board/manifest.js';
import type { Diagnostics } from '../config/diagnostics.js';
import { MANIFEST } from '../generate/manifest.js';
import { t } from '../i18n/index.js';
import type { McpServerConfig } from '../provider/adapter.js';
import { getProvider } from '../provider/registry.js';
import type { AccessProbe, TrackerAdapter } from '../tracker/adapter.js';

/**
 * The target checks of `workcell doctor` (issue #117): the MCP server a session would open answers, takes
 * the key, and the key reads the target. The read goes through the MCP server, as the stations' do
 * (principle I), and which read it is comes from the target's adapter (principle IV). What cannot be
 * checked is a warning with the reason, never a silent pass.
 */

const TIMEOUT_MS = 15_000;
/** Enough of the server's message to act on, in one line. */
const DETAIL_MAX = 200;

/** The tool ran and answered with an error: its text says whether it is about the access. */
class ToolError extends Error {}

/** The server answered: with a failed read, or with a protocol error (it has no such tool, for example). */
function answered(e: Error): boolean {
  if (e instanceof McpError) return e.code !== ErrorCode.RequestTimeout && e.code !== ErrorCode.ConnectionClosed;
  return e instanceof ToolError;
}

/** Opens the server and runs the test read; throws when either fails. */
async function readTarget(http: { url: string; headers: Record<string, string> }, probe: AccessProbe, fetcher: typeof fetch): Promise<void> {
  const client = new Client({ name: 'factory-doctor', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(http.url), { fetch: fetcher, requestInit: { headers: http.headers } });
  try {
    await client.connect(transport, { timeout: TIMEOUT_MS });
    const result = await client.callTool({ name: probe.tool, arguments: probe.args }, undefined, { timeout: TIMEOUT_MS });
    if (result.isError) throw new ToolError(errorText(result.content));
  } finally {
    await client.close().catch(() => {});
  }
}

function errorText(content: unknown): string {
  const parts = Array.isArray(content) ? (content as { text?: unknown }[]) : [];
  return parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join(' ');
}

/**
 * A redirect the client does not follow, or a refusal of the request: the configuration is wrong. A
 * timeout (408) and a rate limit (429) pass by themselves.
 */
function refusal(status: number): boolean {
  return status >= 300 && status < 500 && status !== 408 && status !== 429;
}

/** The address opens as HTTP at all; `fetch` refuses one with a user and password in it. */
function validAddress(address: string): boolean {
  const url = URL.parse(address);
  return url !== null && /^https?:$/.test(url.protocol) && url.username === '' && url.password === '';
}

/** Something answered, but not in MCP: a page (a wrong path, a network sign-in) or another JSON. */
function notMcp(e: Error): boolean {
  if (e instanceof StreamableHTTPError) return e.code === -1;
  return e instanceof SyntaxError || Array.isArray((e as { issues?: unknown }).issues);
}

const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

const RUN = /\\+/g;
const RUN_MAX = 64;

/**
 * How each character of a secret may come in an error, since a server may echo the request: as it is,
 * percent-encoded (in a URL) or escaped (in JSON). A run of backslashes counts as one, here and in the
 * text, so a value escaped more than once is the same as one escaped once; a run that comes encoded
 * counts as one too, up to `RUN_MAX`, so a long one costs no more at each place of the text.
 */
function characterForms(secret: string): RegExp[][] {
  const hex = (code: number, width: number) => code.toString(16).padStart(width, '0');
  return [...secret.replace(RUN, '\\')].map((c, i, all) => {
    // After a backslash of the secret, the one of the escape is in the same run.
    const slash = all[i - 1] === '\\' ? '\\\\?' : '\\\\';
    const percent = [...Buffer.from(c)].map((byte) => `%${hex(byte, 2)}`).join('');
    const unicode = c.split('').map((unit, n) => `${n === 0 ? slash : '\\\\'}u${hex(unit.charCodeAt(0), 4)}`).join('');
    const forms = [percent, unicode, c === '\\' ? '\\\\' : `\\\\?${escapeRegExp(c)}`];
    if (c === '\\') forms.push(`(?:%5c|\\\\u005c|\\\\){1,${RUN_MAX}}`);
    if (c < ' ') forms.push(`${slash}${JSON.stringify(c).slice(1, -1).at(-1)!}`);
    if (c === ' ') forms.push('\\+');
    return forms.map((form) => new RegExp(form, 'iy'));
  });
}

/** Where a secret that starts at `start` ends, or -1. Every form is followed at once: the time does not grow with the ways to read the text. */
function secretEnd(text: string, start: number, characters: RegExp[][]): number {
  let ends = new Set([start]);
  for (const forms of characters) {
    const next = new Set<number>();
    for (const at of ends) {
      for (const form of forms) {
        form.lastIndex = at;
        if (form.test(text)) next.add(form.lastIndex);
      }
    }
    if (next.size === 0) return -1;
    ends = next;
  }
  return Math.max(...ends);
}

function hideSecret(text: string, secret: string): string {
  const characters = characterForms(secret);
  let out = '';
  let at = 0;
  while (at < text.length) {
    const end = secretEnd(text, at, characters);
    out += end > at ? '***' : text[at];
    at = end > at ? end : at + 1;
  }
  return out;
}

/** The message in one short line, without any value of the configuration that could be the key. */
function detailOf(e: Error, secrets: string[]): string {
  const cause = e.cause instanceof Error ? ` (${e.cause.message})` : '';
  // The longest first: a key inside a longer value must not leave the rest of it behind.
  const clean = [...secrets].sort((a, b) => b.length - a.length).reduce(hideSecret, `${e.message}${cause}`.replace(RUN, '\\'));
  const line = clean.replace(/\s+/g, ' ').trim();
  const status = e instanceof StreamableHTTPError && (e.code ?? 0) > 0 ? `HTTP ${e.code}: ` : '';
  return `${status}${line.length > DETAIL_MAX ? `${line.slice(0, DETAIL_MAX)}…` : line}` || t('commands.doctor.noOutput');
}

/** Checks one target and reports what is wrong or was not checked. */
class TargetCheck {
  private readonly params: Record<string, string>;

  constructor(
    private readonly name: string,
    private readonly target: ManifestTarget,
    private readonly keyEnv: string | null | undefined,
    private readonly diag: Diagnostics,
  ) {
    this.params = { target: name, server: target.mcpServer, place: target.repository ?? target.project };
  }

  async run(dir: string, env: NodeJS.ProcessEnv, fetcher: typeof fetch): Promise<void> {
    const adapter = await this.adapter(dir);
    if (!adapter?.accessProbe) return;
    const server = getProvider().mcpServer(dir, this.target.mcpServer, env);
    if (!server) return this.notChecked(MANIFEST, t('commands.target.noServer', this.params));
    const http = this.httpOf(server);
    if (!http) return;
    const probe = adapter.accessProbe(this.target);
    try {
      await readTarget(http, probe, fetcher);
    } catch (e) {
      this.failed(e as Error, server, probe);
    }
  }

  /** The adapter a session uses: built-in, or the copy `apply` made of the preset's. One that does not read is reported. */
  private async adapter(dir: string): Promise<TrackerAdapter | undefined> {
    try {
      return await readTargetAdapter(dir, this.target.type);
    } catch (e) {
      if (!(e instanceof BoardConfigError)) throw e;
      this.notChecked(adapterFile(this.target.type), e.message);
      return undefined;
    }
  }

  /** The server's address and headers when the read would show what a session gets; otherwise reports why not. */
  private httpOf({ where, http, withheld, missing }: McpServerConfig): McpServerConfig['http'] {
    if (!http) this.notChecked(where, t('commands.target.notHttp', this.params));
    // Before the missing ones: setting a variable the provider does not send would not help.
    else if (withheld?.certain) this.diag.error(where, this.name, 'target-key-not-sent', t('commands.target.keyNotSent', { ...this.params, reason: withheld.reason }));
    else if (withheld) this.notChecked(where, withheld.reason);
    else if (missing.length > 0) this.notChecked(where, t('commands.target.missingEnv', { ...this.params, names: missing.join(', ') }));
    else if (!validAddress(http.url)) this.diag.error(where, this.name, 'target-server-unreachable', t('commands.target.invalidAddress', this.params));
    else return http;
    return undefined;
  }

  private notChecked(where: string, reason: string): void {
    this.diag.warn(where, this.name, 'target-not-checked', t('commands.target.notChecked', { ...this.params, reason }));
  }

  private failed(e: Error, server: McpServerConfig, probe: AccessProbe): void {
    const params = { ...this.params, detail: detailOf(e, server.secrets) };
    if (!answered(e)) return this.notOpened(e, server, params);
    if (probe.denied(e.message)) return this.diag.error(server.where, this.name, 'target-not-readable', t('commands.target.notReadable', params));
    this.notChecked(server.where, t('commands.target.otherError', params));
  }

  /** The server did not take the connection, or there was no answer at all. */
  private notOpened(e: Error, server: McpServerConfig, params: Record<string, string>): void {
    const { where } = server;
    const status = e instanceof StreamableHTTPError ? (e.code ?? 0) : 0;
    if (status === 401 || status === 403) {
      if (!this.sendsKey(server)) return this.notChecked(where, t('commands.target.sessionLogin', params));
      return this.diag.error(where, this.name, 'target-key-refused', t('commands.target.keyRefused', params));
    }
    if (refusal(status)) return this.diag.error(where, this.name, 'target-server-unreachable', t('commands.target.requestRefused', params));
    this.diag.warn(where, this.name, 'target-server-unreachable', t(notMcp(e) ? 'commands.target.notMcp' : 'commands.target.unreachable', params));
  }

  /** The configuration sends a key: by the factory's `keyEnv`, or by the name of a header or parameter. */
  private sendsKey(server: McpServerConfig): boolean {
    return server.hasKey || (typeof this.keyEnv === 'string' && server.variables.includes(this.keyEnv));
  }
}

export async function checkTarget(dir: string, env: NodeJS.ProcessEnv, fetcher: typeof fetch, diag: Diagnostics): Promise<void> {
  const { targets, keyEnv } = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as { targets: Record<string, ManifestTarget>; keyEnv?: string | null };
  // A forge is checked in the clone, without its server: src/commands/doctor-forge.ts.
  const trackers = Object.entries(targets).filter(([, target]) => (target as { kind?: string }).kind !== 'forge');
  for (const [name, target] of trackers) await new TargetCheck(name, target, keyEnv, diag).run(dir, env, fetcher);
}
