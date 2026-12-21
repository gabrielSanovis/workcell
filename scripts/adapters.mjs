// The built-in adapters (spec 008, R1), read once at build time: src/tracker/adapters/<type>/.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = new URL('../', import.meta.url);
const DIR = new URL('src/tracker/adapters/', root);

/** Folder order: jira first, then github, as the registry listed them before 008. */
const ORDER = ['jira', 'github'];

/** `{ type: { adapter, docs } }`: the parsed adapter.yaml and the doc.<locale>.md templates. */
export function builtinAdapters() {
  const types = readdirSync(DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  return Object.fromEntries(
    types.map((type) => {
      const dir = new URL(`${type}/`, DIR);
      const docs = Object.fromEntries(
        readdirSync(dir)
          .map((f) => /^doc\.(.+)\.md$/.exec(f))
          .filter(Boolean)
          .map((m) => [m[1], readFileSync(new URL(m[0], dir), 'utf8').replace(/\r\n/g, '\n')]),
      );
      return [type, { adapter: parse(readFileSync(new URL('adapter.yaml', dir), 'utf8')), docs }];
    }),
  );
}

/** The copy the compiled code reads outside the bundles (tests, `dist/`). */
export function writeDistAdapters() {
  const out = fileURLToPath(new URL('dist/tracker/adapters.json', root));
  writeFileSync(out, JSON.stringify(builtinAdapters()));
  return out;
}
