import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { looksLikeSecret } from '../config/check.js';
import { isRouteAvailable } from '../config/factory-config.js';
import { Diagnostics } from '../config/diagnostics.js';
import { installerFile } from '../config/names.js';
import { normalizeEol } from '../config/files.js';
import { type FactoryModel, loadFactory } from '../factory.js';
import { CATALOGS, type MessageKey, t } from '../i18n/index.js';
import { type CommandDeps, type CommandOptions, loadDeps } from './context.js';
import type { Outcome } from './run.js';

/** No pacote publicado, o esbuild troca isto pelo texto do install.ps1 (scripts/bundle.mjs). */
declare const FACTORY_INSTALLER_SOURCE: string | undefined;

function template(): string {
  const text = typeof FACTORY_INSTALLER_SOURCE === 'string' ? FACTORY_INSTALLER_SOURCE : readFileSync(new URL('../../src/templates/install.ps1', import.meta.url), 'utf8');
  return normalizeEol(text).replace(/^﻿/, '');
}

/**
 * Endereço https do repositório, sem usuário nem senha: o login é do Git Credential Manager no
 * navegador, nunca do instalador (FR-024, Princípio V).
 */
export function publicRepoUrl(remote: string): string | undefined {
  let url: URL;
  try {
    url = new URL(remote.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') return undefined;
  url.username = '';
  url.password = '';
  return url.toString().replace(/\/$/, '');
}

function repoName(url: string): string {
  const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? 'projeto');
  return last.replace(/\.git$/, '').replace(/[^A-Za-z0-9._-]+/g, '-');
}

/** A estação de entrada do primeiro roteiro disponível, para o exemplo do fim do instalador. */
function firstStation(model: FactoryModel): string {
  const route = Object.entries(model.preset.routes).find(([type]) => isRouteAvailable(model.config, type));
  return route?.[1][0] ?? model.setups[0]?.station.id ?? 'refinar';
}

const psQuote = (value: string): string => value.replace(/'/g, "''");

export function installerScript(model: FactoryModel, url: string): string {
  const values: Record<string, string> = {
    __FACTORY__: model.config.name,
    __REPO_URL__: psQuote(url),
    __REPO_NAME__: psQuote(repoName(url)),
    __KEY_ENV__: psQuote(model.config.tracker.keyEnv ?? ''),
    __FIRST_STATION__: firstStation(model),
    __PROJECT__: model.config.tracker.project,
    __INSTALLER_FILE__: installerFileName(model),
  };
  const locale = model.config.locale;
  // Primeiro os textos no idioma da fábrica (alguns citam a fábrica e a estação), depois os valores.
  const texts = template().replace(/__T_([A-Za-z]+)__/g, (whole, name: string) => (isInstallerText(name) ? t(`generated.installer.${name}`, {}, locale) : whole));
  const body = texts.replace(/__[A-Z_]+__/g, (key) => values[key] ?? key);
  // BOM: o Windows PowerShell 5.1 lê .ps1 sem BOM na página de código do sistema e estraga os acentos.
  return `﻿${t('generated.installer.generated', {}, locale)}\n${body}`;
}

type InstallerText = MessageKey extends infer K ? (K extends `generated.installer.${infer N}` ? N : never) : never;

/** Um `__T_<nome>__` do instalar.ps1 que é texto do instalador no catálogo. */
function isInstallerText(name: string): name is InstallerText {
  return `generated.installer.${name}` in CATALOGS.en;
}

/** O nome padrão do arquivo (src/config/names.ts): o comentário do começo do instalador cita o mesmo. */
export function installerFileName(model: FactoryModel): string {
  return installerFile(model.config.schemaVersion, model.config.name, model.config.locale);
}

/** installer: gera o install-<fábrica>.ps1 (`instalar-` antes da schemaVersion 3) de primeiro acesso, com o endereço do repositório fixo (FR-024, R10). */
export async function runInstaller(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  const model = await loadFactory(opts.dir, loadDeps(opts, deps), diag);
  if (!model) return { diag };
  const remote = await deps.git(['remote', 'get-url', 'origin'], opts.dir).catch(() => '');
  const url = publicRepoUrl(remote);
  if (!url) {
    diag.error('git', 'origin', 'repository-without-https', t('commands.installer.noHttps'));
    return { diag, model };
  }
  const script = installerScript(model, url);
  if (script.split(/[\s"'`,;()<>{}[\]|]+/).some(looksLikeSecret)) {
    diag.error('git', 'origin', 'secret-in-generated', t('commands.installer.secret'));
    return { diag, model };
  }
  const file = resolve(opts.dir, opts.out ?? installerFileName(model));
  await writeFile(file, script, 'utf8');
  return { diag, model, file };
}
