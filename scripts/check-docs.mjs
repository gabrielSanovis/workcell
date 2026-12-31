// Verifies that English and pt-BR documentation stay in sync: equivalent section titles and
// levels in the same order, reciprocal language selector links, and valid relative links / anchors.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PAIRS = [
  {
    en: 'README.md',
    pt: 'README.pt-BR.md',
    enLink: 'README.pt-BR.md',
    ptLink: 'README.md',
    sections: [
      [1, 'workcell', 'workcell'],
      [2, 'Why', 'Por que'],
      [2, 'How it works', 'Como funciona'],
      [2, 'Supported today', 'Suportado hoje'],
      [2, 'Getting started', 'Começar'],
      [2, 'Commands', 'Comandos'],
      [2, 'Codebase', 'Código'],
      [2, 'Development', 'Desenvolvimento'],
      [2, 'Publishing a release', 'Publicar uma versão'],
      [2, 'License', 'Licença'],
    ],
  },
  {
    en: 'docs/guide.md',
    pt: 'docs/guide.pt-BR.md',
    enLink: 'guide.pt-BR.md',
    ptLink: 'guide.md',
    sections: [
      [1, 'Software Factory', 'Fábrica de software'],
      [2, 'What it is', 'O que é'],
      [2, 'Core abstractions', 'As abstrações'],
      [2, 'Using the factory', 'Usar a fábrica'],
      [3, 'What the factory guarantees', 'O que a fábrica garante'],
      [3, 'Your name', 'Seu nome'],
      [3, 'Limits and the API key', 'Limites e a chave'],
      [3, 'Session start', 'Início de sessão'],
      [2, 'Local board', 'Board local'],
      [3, 'Approving from the board', 'Aval pelo board'],
      [3, 'When an approval line does not count', 'Quando uma linha de aval não vale'],
      [3, 'When Jira is down', 'Jira fora do ar'],
      [3, 'The batch', 'O lote'],
      [2, 'First-time setup (product and QA)', 'Primeiro acesso (produto e QA)'],
      [2, 'Installing workcell', 'Instalar o workcell'],
      [2, "Configuring a project's factory", 'Configurar a fábrica de um projeto'],
      [3, 'GitHub Issues as the tracker', 'GitHub Issues como tracker'],
      [3, 'Pull requests and reviews', 'Pull requests e revisões'],
      [3, 'Where a station tests', 'Onde uma estação testa'],
      [3, 'When the factory may merge', 'Quando a fábrica pode fazer merge'],
      [3, 'Generate, validate, and check', 'Gerar, validar e conferir'],
      [3, 'The plant graph', 'O grafo da planta'],
      [3, "Swapping a station's machine", 'Trocar a máquina de uma estação'],
      [3, 'Updating the preset and external skill packs', 'Atualizar o preset e as skills externas'],
      [2, 'Changing the line', 'Mudar a linha'],
      [2, 'Maintaining the preset', 'Manter o preset'],
      [3, 'An adapter for another tracker', 'Um adaptador para outro tracker'],
      [2, 'Distribution', 'Distribuição'],
      [2, 'Accepted risk', 'Risco aceito'],
      [3, 'What board approval guarantees', 'O que o aval pelo board garante'],
    ],
  },
];

function stripCodeBlocks(markdown) {
  const lines = markdown.split(/\r?\n/);
  const kept = [];
  let fence = '';
  for (const line of lines) {
    const match = line.match(/^\s*(`{3,}|~{3,})/);
    if (match) {
      const mark = match[1][0];
      if (!fence) fence = mark;
      else if (fence === mark) fence = '';
      continue;
    }
    if (!fence) kept.push(line);
  }
  return kept;
}

function extractHeadings(markdown) {
  const headings = [];
  for (const line of stripCodeBlocks(markdown)) {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (match) headings.push({ level: match[1].length, text: match[2].trim() });
  }
  return headings;
}

function githubSlug(text, seen) {
  const base = text
    .toLowerCase()
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

function collectSlugs(markdown) {
  const seen = new Map();
  return new Set(extractHeadings(markdown).map((h) => githubSlug(h.text, seen)));
}

function formatHeading(heading) {
  return heading ? `${'#'.repeat(heading.level)} ${heading.text}` : '<missing>';
}

function checkHeadingsAgainstMap(file, headings, expected, errors) {
  const limit = Math.max(headings.length, expected.length);
  for (let i = 0; i < limit; i += 1) {
    const actual = headings[i];
    const target = expected[i];
    if (!actual || !target || actual.level !== target.level || actual.text !== target.text) {
      errors.push(`${file} section #${i + 1}: expected "${formatHeading(target)}", got "${formatHeading(actual)}"`);
      return;
    }
  }
}

function checkStructure(pair, enHeadings, ptHeadings, errors) {
  const expectedEn = pair.sections.map(([level, text]) => ({ level, text }));
  const expectedPt = pair.sections.map(([level, , text]) => ({ level, text }));
  checkHeadingsAgainstMap(pair.en, enHeadings, expectedEn, errors);
  checkHeadingsAgainstMap(pair.pt, ptHeadings, expectedPt, errors);
}

function checkLinks(relPath, markdown, counterpartLink, errors) {
  const stripped = stripCodeBlocks(markdown).join('\n').replace(/`[^`]*`/g, '');
  if (!stripped.includes(`(${counterpartLink})`)) {
    errors.push(`${relPath}: missing language selector link "(${counterpartLink})"`);
  }
  const dir = dirname(join(ROOT, relPath));
  const ownSlugs = collectSlugs(markdown);
  for (const match of stripped.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    checkSingleLink(relPath, dir, ownSlugs, match[1], errors);
  }
}

function checkSingleLink(relPath, dir, ownSlugs, target, errors) {
  if (/^(https?:|mailto:)/i.test(target)) return;
  const [filePart, anchor] = target.split('#');
  if (!filePart) {
    if (anchor && !ownSlugs.has(anchor)) errors.push(`${relPath}: broken anchor "#${anchor}"`);
    return;
  }
  const resolved = resolve(dir, filePart);
  if (!existsSync(resolved)) {
    errors.push(`${relPath}: broken relative link "${target}"`);
    return;
  }
  if (anchor && resolved.endsWith('.md')) {
    const targetSlugs = collectSlugs(readFileSync(resolved, 'utf8'));
    if (!targetSlugs.has(anchor)) errors.push(`${relPath}: broken anchor "${target}"`);
  }
}

function main() {
  const errors = [];
  for (const pair of PAIRS) {
    const enText = readFileSync(join(ROOT, pair.en), 'utf8');
    const ptText = readFileSync(join(ROOT, pair.pt), 'utf8');
    checkStructure(pair, extractHeadings(enText), extractHeadings(ptText), errors);
    checkLinks(pair.en, enText, pair.enLink, errors);
    checkLinks(pair.pt, ptText, pair.ptLink, errors);
  }
  if (errors.length > 0) {
    for (const err of errors) console.error(`check-docs: ${err}`);
    process.exit(1);
  }
  console.log(`check-docs: ok (${PAIRS.length} doc pairs verified)`);
}

main();
