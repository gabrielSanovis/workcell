// Verifies that English and pt-BR documentation stay in sync: same section heading levels
// in the same order, reciprocal language selector links, and valid relative links / anchors.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PAIRS = [
  { en: 'README.md', pt: 'README.pt-BR.md', enLink: 'README.pt-BR.md', ptLink: 'README.md' },
  { en: 'docs/guide.md', pt: 'docs/guide.pt-BR.md', enLink: 'guide.pt-BR.md', ptLink: 'guide.md' },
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

function checkStructure(pair, enHeadings, ptHeadings, errors) {
  const limit = Math.max(enHeadings.length, ptHeadings.length);
  for (let i = 0; i < limit; i += 1) {
    const en = enHeadings[i];
    const pt = ptHeadings[i];
    if (!en || !pt || en.level !== pt.level) {
      const enDesc = en ? `${'#'.repeat(en.level)} ${en.text}` : '<missing>';
      const ptDesc = pt ? `${'#'.repeat(pt.level)} ${pt.text}` : '<missing>';
      errors.push(`${pair.en} <-> ${pair.pt} section #${i + 1}: "${enDesc}" vs "${ptDesc}"`);
      return;
    }
  }
}

function checkLinks(relPath, markdown, counterpartLink, errors) {
  const stripped = stripCodeBlocks(markdown).join('\n').replace(/`[^`]*`/g, '');
  if (!stripped.includes(`(${counterpartLink})`)) {
    errors.push(`${relPath}: missing language selector link "(${counterpartLink})"`);
  }
  const dir = dirname(join(ROOT, relPath));
  const ownSlugs = collectSlugs(markdown);
  for (const match of stripped.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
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
