import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { FileFormatError, parseFrontmatter } from '../config/files.js';
import type { PackSource } from '../preset/model.js';
import { ExternalError } from '../preset/resolve.js';
import { listFiles } from '../util/hash.js';

/** Roda o git e devolve a saída; falha com erro comum (o chamador transforma em ExternalError). */
export type GitRunner = (args: string[], cwd?: string) => Promise<string>;

export interface PackDeps {
  git: GitRunner;
  /** Pasta do cache de pacotes do usuário. */
  cacheDir: string;
  /** Pacotes a baixar de novo, sem o cache: o `workcell update` que aceita a troca de commit. */
  refresh?: ReadonlySet<string>;
}

export interface FetchedPack {
  name: string;
  source: string;
  ref: string;
  commit: string;
  dir: string;
}

const SAFE = /[^A-Za-z0-9._-]/g;

/** `git clone --depth 1 --branch <tag>` no cache; com o cache presente, só lê o commit (R5). */
export async function fetchPack(name: string, pack: PackSource, deps: PackDeps): Promise<FetchedPack> {
  const dir = join(deps.cacheDir, name.replace(SAFE, '_'), pack.ref.replace(SAFE, '_'));
  if (deps.refresh?.has(name)) await rm(dir, { recursive: true, force: true });
  const cached = await stat(join(dir, '.git')).catch(() => undefined);
  try {
    // `--` antes do endereço: uma source começando com - não vira opção do git.
    if (!cached) await deps.git(['clone', '--quiet', '--depth', '1', '--branch', pack.ref, '--', pack.source, dir]);
    const commit = (await deps.git(['rev-parse', 'HEAD'], dir)).trim();
    return { name, source: pack.source, ref: pack.ref, commit, dir };
  } catch (e) {
    throw new ExternalError(`não foi possível obter o pacote de skills ${name} (${pack.source} ${pack.ref}): ${(e as Error).message}`);
  }
}

/** Nome da skill → pasta relativa no pacote. O nome vem do cabeçalho `name` do SKILL.md. */
export async function indexSkills(packDir: string): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  for (const rel of await listFiles(packDir)) {
    if (!rel.endsWith('/SKILL.md')) continue;
    const skillDir = rel.slice(0, -'/SKILL.md'.length);
    const name = skillName(await readFile(join(packDir, rel), 'utf8'), rel) ?? skillDir.split('/').pop()!;
    if (index.has(name)) throw new ExternalError(`o pacote tem duas skills chamadas ${name}: ${index.get(name)} e ${skillDir}`);
    index.set(name, skillDir);
  }
  return index;
}

function skillName(text: string, file: string): string | undefined {
  try {
    const { data } = parseFrontmatter(text, file);
    const name = (data as { name?: unknown } | null)?.name;
    return typeof name === 'string' ? name : undefined;
  } catch (e) {
    if (e instanceof FileFormatError) return undefined;
    throw e;
  }
}

function citations(text: string, names: Iterable<string>): string[] {
  const found: string[] = [];
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\`/?${escaped}\`|"${escaped}"`).test(text)) found.push(name);
  }
  return found;
}

export interface Closure {
  /** Skills a copiar, em ordem, com as dependências citadas no texto. */
  skills: string[];
  /** Raízes pedidas que o pacote não tem. */
  missing: string[];
}

/** As skills pedidas e as que elas citam pelo nome, transitivamente, menos as excluídas. */
export async function resolveClosure(packDir: string, index: Map<string, string>, roots: string[], exclude: string[]): Promise<Closure> {
  const missing = roots.filter((r) => !index.has(r));
  const seen = new Set<string>();
  const queue = roots.filter((r) => index.has(r));
  while (queue.length > 0) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const skillDir = index.get(name)!;
    for (const rel of await listFiles(join(packDir, skillDir))) {
      if (!rel.endsWith('.md')) continue;
      const text = await readFile(join(packDir, skillDir, rel), 'utf8');
      for (const dep of citations(text, index.keys())) {
        if (dep !== name && !exclude.includes(dep) && !seen.has(dep)) queue.push(dep);
      }
    }
  }
  return { skills: [...seen].sort(), missing };
}

export interface VendoredFile {
  /** Caminho relativo a `.claude/skills/`. */
  path: string;
  content: Buffer;
}

const LICENSE_NAMES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'];

/** Os arquivos de cada skill sem alteração, mais a licença do pacote quando a skill não tem a sua. */
export async function vendorFiles(packDir: string, index: Map<string, string>, skills: string[]): Promise<VendoredFile[]> {
  const license = await packLicense(packDir);
  const out: VendoredFile[] = [];
  for (const skill of skills) {
    const skillDir = index.get(skill)!;
    const files = await listFiles(join(packDir, skillDir));
    for (const rel of files) out.push({ path: `${skill}/${rel}`, content: await readFile(join(packDir, skillDir, rel)) });
    if (license && !files.some((f) => LICENSE_NAMES.includes(f))) out.push({ path: `${skill}/${license.name}`, content: license.content });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

async function packLicense(packDir: string): Promise<{ name: string; content: Buffer } | undefined> {
  for (const name of LICENSE_NAMES) {
    const content = await readFile(join(packDir, name)).catch(() => undefined);
    if (content) return { name, content };
  }
  return undefined;
}
