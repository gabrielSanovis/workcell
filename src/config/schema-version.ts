/**
 * The `schemaVersion`s of `factory/factory.yaml` this engine reads. A module of its own, with no
 * imports, so the lockfile and the generators can ask about the version without loading the reader.
 */
export const SCHEMA_VERSIONS: readonly number[] = [1, 2, 3, 4];
export type SchemaVersion = 1 | 2 | 3 | 4;
export const LATEST_SCHEMA: SchemaVersion = 4;
/** The first `schemaVersion` with targets, origins and products (spec 007). */
export const PRODUCTS_SCHEMA = 4;
