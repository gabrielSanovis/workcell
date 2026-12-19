/**
 * Diagnostic codes are part of the factory's contract: the `--json` of `validate`, `plan`, `apply`,
 * `doctor` and the other commands carries them, and people automate on them (issue #53). They are in
 * English, following docs/glossary.md.
 *
 * Up to 0.4 the codes were in Portuguese. For one minor version (0.41.x) the old code is still accepted
 * as an alias and goes out next to the new one, as `legacyCode` in the `--json`; it is removed in 0.42.0
 * (CHANGELOG). "Accepted" matters for the doctor: it runs the `session-start.ps1` the project already
 * has, which keeps emitting the old codes until the next `workcell apply`.
 *
 * Keep this table in step with the "Diagnostic codes" table in docs/glossary.md (a test checks it).
 */
export const LEGACY_CODES: Readonly<Record<string, string>> = {
  'arquivo-compartilhado-invalido': 'invalid-shared-file',
  'arquivo-repetido': 'duplicate-file',
  'atualizacao-desfeita': 'update-reverted',
  'atualizacao-falhou': 'update-failed',
  'aval-obrigatorio': 'approval-required',
  'bancada-vazia': 'empty-bench',
  'board-desatualizado': 'board-outdated',
  'board-falhou': 'board-failed',
  'board-indisponivel': 'board-unavailable',
  'board-nao-abre': 'board-not-starting',
  'board-ocupado': 'board-busy',
  'board-pasta': 'board-folder-not-writable',
  'board-so-leitura': 'board-read-only',
  'caminho-fora-do-projeto': 'path-outside-project',
  'caminho-invalido': 'invalid-path',
  'campo-desconhecido': 'unknown-field',
  'campo-movido': 'field-moved',
  'campo-obrigatorio': 'required-field',
  'chave-ausente': 'key-env-unset',
  'compat-vazio': 'empty-compat',
  'configuracao-ausente': 'missing-config',
  'conflito-com-arquivo-manual': 'conflicts-with-manual-file',
  'contrato-incompativel': 'incompatible-contract',
  'conversao-falha': 'conversion-mismatch',
  'custo-sem-medida': 'cost-not-measured',
  'dependencia-externa': 'external-dependency',
  'destino-externo': 'single-external-target',
  'destino-sem-servidor': 'target-without-server',
  'entrada-invalida': 'invalid-input',
  'erro-interno': 'internal-error',
  'escrita-desconhecida': 'unknown-write',
  'estacao-depreciada': 'deprecated-station',
  'estacao-desconhecida': 'unknown-station',
  'estacao-fora-de-roteiro': 'station-outside-route',
  'estacao-removida': 'station-removed',
  'estado-desconhecido': 'unknown-state',
  'estado-removido': 'state-removed',
  'estado-sem-traducao': 'unmapped-state',
  'estrutura-do-preset': 'preset-structure',
  'fabrica-desatualizada': 'factory-outdated',
  'fabrica-nao-instalada': 'factory-not-installed',
  'faixa-invalida': 'invalid-range',
  'gerado-diferente': 'generated-mismatch',
  'hooks-so-windows': 'hooks-windows-only',
  'hook-nao-bloqueia': 'hook-not-blocking',
  'id-invalido': 'invalid-id',
  'invariante': 'invariant',
  'inspecao-vazia': 'empty-inspection',
  'limites-desligados': 'limits-disabled',
  'local-obrigatorio': 'local-board-required',
  'locale-invalido': 'invalid-locale',
  'lote-ausente': 'missing-batch',
  'lockfile-ausente': 'missing-lockfile',
  'lockfile-desatualizado': 'outdated-lockfile',
  'lockfile-invalido': 'invalid-lockfile',
  'maquina-de-outra-estacao': 'machine-of-other-station',
  'maquina-desconhecida': 'unknown-machine',
  'maquina-duplicada': 'duplicate-machine',
  'maquina-mudou-de-estacao': 'machine-changed-station',
  'maquina-removida': 'machine-removed',
  'marcacao-recusada': 'markup-rejected',
  'migracao-invalida': 'invalid-migration',
  'migracao-manual': 'manual-migration',
  'migracao-pendente': 'pending-migration',
  'motor-ausente': 'missing-engine',
  'motor-incompativel': 'incompatible-engine',
  'mudanca-local': 'local-changes',
  'node-antigo': 'node-outdated',
  'node-ausente': 'node-missing',
  'nome-de-variavel': 'expected-variable-name',
  'nome-invalido': 'invalid-name',
  'nome-reservado': 'reserved-name',
  'operador-invalido': 'invalid-operator',
  'origem-invalida': 'invalid-source',
  'outro-servidor-do-tracker': 'other-tracker-server',
  'pacote-desconhecido': 'unknown-pack',
  'pacote-do-preset': 'preset-pack',
  'pacote-mudou': 'pack-changed',
  'parametro-desconhecido': 'unknown-parameter',
  'parametro-sem-padrao': 'parameter-without-default',
  'permissao-fora-da-estacao': 'permission-outside-station',
  'preset-ausente': 'missing-preset',
  'preset-sem-versao': 'preset-without-version',
  'remocao-sem-depreciacao': 'removal-without-deprecation',
  'repositorio-sem-https': 'repository-without-https',
  'roteiro-perdeu-estacao': 'route-lost-station',
  'roteiro-quebrado': 'broken-route',
  'roteiro-sem-tipo': 'route-without-type',
  'roteiro-vazio': 'empty-route',
  'schema-antiga': 'old-schema',
  'schema-desconhecida': 'unknown-schema',
  'segredo': 'secret',
  'segredo-no-gerado': 'secret-in-generated',
  'sem-chave': 'key-header-without-key-env',
  'sem-login': 'git-not-logged-in',
  'sem-nome': 'missing-name',
  'sem-rede': 'offline',
  'sem-versao': 'missing-version',
  'servidor-repetido': 'duplicate-server',
  'skill-ausente': 'missing-skill',
  'skill-ausente-no-pacote': 'skill-missing-from-pack',
  'skill-nao-instalada': 'skill-not-installed',
  'sintaxe': 'syntax-error',
  'status-geral-no-tipo': 'general-status-for-type',
  'tipo-compartilhado': 'shared-type',
  'tipo-desconhecido': 'unknown-type',
  'tipo-invalido': 'invalid-type',
  'tipo-nao-aceito': 'type-not-accepted',
  'tracker-desconhecido': 'unknown-tracker',
  'url-invalida': 'invalid-url',
  'valor-invalido': 'invalid-value',
  'versao-divergente': 'version-mismatch',
  'versao-invalida': 'invalid-version',
  'versao-nao-subiu': 'version-not-bumped',
};

/**
 * Codes born in English, after 0.4: they never had a Portuguese name, so they have no alias. Keep this
 * list in step with the rows of the "Diagnostic codes" table in docs/glossary.md whose legacy code is
 * "—" (a test checks it, and that every code the commands and the session-start hook emit is in one of the
 * two tables).
 */
export const CODES_WITHOUT_LEGACY: readonly string[] = [
  'duplicate-line',
  'engine-mismatch',
  'line-delivers-mismatch',
  'provider-fails-open',
  'single-origin',
  'unknown-product',
  'unmapped-product',
  'unsupported-place',
  'unused-product',
  'use-trackers',
];

// Maps, not object lookups: a code such as `constructor` must not pick up Object.prototype.
const TO_CODE: ReadonlyMap<string, string> = new Map(Object.entries(LEGACY_CODES));
const TO_LEGACY: ReadonlyMap<string, string> = new Map(Object.entries(LEGACY_CODES).map(([old, code]) => [code, old]));

/** The current code for `code`: an old (Portuguese) code becomes its English name; anything else stays. */
export function canonicalCode(code: string): string {
  return TO_CODE.get(code) ?? code;
}

/** The old code still sent as an alias in 0.41.x, or undefined for a code that never had one. */
export function legacyCode(code: string): string | undefined {
  return TO_LEGACY.get(canonicalCode(code));
}
