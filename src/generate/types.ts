import { tGenerated } from '../i18n/generated.js';
import type { Locale } from '../i18n/locale.js';

/**
 * Cabeçalho dos arquivos inteiros gerados (contracts/gerados.md), no idioma da fábrica. O texto fixo
 * fica para o cabeçalho dos scripts dos hooks, que é gerado sem o modelo da fábrica.
 */
export const GENERATED_NOTE = 'gerado pelo workcell apply a partir de factory/factory.yaml; não edite';
export const generatedNote = (locale: Locale): string => tGenerated('generated.note', {}, locale);
export const generatedMd = (locale: Locale): string => `<!-- ${generatedNote(locale)} -->`;

/** Arquivo inteiro do motor: texto gerado ou cópia de skill (conteúdo conhecido ou só o hash). */
export interface OwnedFile {
  path: string;
  /** Ausente no `plan --check`, quando a cópia vem do lockfile e só o hash é conhecido. */
  content?: Buffer;
  sha256: string;
  origin: 'gerado' | 'pacote' | 'local';
}

/** Chave gerenciada num JSON compartilhado (settings.json, .mcp.json). */
export interface ManagedJsonItem {
  /** Como a chave aparece no lockfile, ex.: `permissions.ask[mcp__x__y]`. */
  key: string;
  path: string[];
  /** `factoryHook`: troca, num array de hooks, as entradas da fábrica pela atual. */
  kind: 'set' | 'setIfAbsent' | 'arrayItem' | 'factoryHook';
  value: unknown;
}

export interface ManagedOutput {
  json: { file: string; items: ManagedJsonItem[] }[];
  /** Bloco entre marcadores num Markdown escrito à mão. */
  block?: { file: string; content: string };
  /** Linhas que precisam existir no arquivo (ex.: `.gitignore`), com o comentário que as apresenta. */
  lines?: { file: string; lines: string[]; header: string };
}

export interface PackLock {
  source: string;
  ref: string;
  commit: string;
  files: Record<string, string>;
}

export interface Lock {
  lockVersion: 1;
  motor: string;
  /** O idioma em que os gerados saíram; ausente nos lockfiles de antes dele, que eram todos em pt-BR. */
  locale: Locale;
  preset: { uses: string; resolved: string; version: string; sha256: string };
  packs: Record<string, PackLock>;
  generated: Record<string, string>;
  managed: Record<string, string[]>;
  adopted: Record<string, string>;
  /**
   * Hash of each project skill the plant attaches to a station (issue #84), by folder. Absent when
   * there is none, so lockfiles from before the field stay the same.
   */
  projectSkills?: Record<string, string>;
  /**
   * The plant's `schemaVersion` and the preset's `presetSchema`, from `schemaVersion` 4 on (spec 007
   * R10). A lockfile without them is one of a plant below 4, so an engine update alone writes the
   * same lockfile as before.
   */
  schemaVersion?: number;
  presetSchema?: number;
  /**
   * The preset's adapter of the plant's target (spec 008, R10), by type: its folder in the preset and the
   * hash of it. Absent with a built-in adapter, which `motor` covers.
   */
  adapters?: Record<string, { path: string; sha256: string }>;
}

export const LOCK_FILE = 'factory/factory.lock.json';
