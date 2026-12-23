# Contract: adapters in the preset

Only what changes from `presetSchema` 2 ([007/contracts/preset.md](../../007-plant-products/contracts/preset.md)).
The schema number does not change ([research R9](../research.md#r9-compatibility-the-built-ins-generate-the-same-bytes)).

## Layout

```text
presets/acme-factory/
  preset.yaml
  stations/...
  machines/...
  adapters/                      # new, optional
    acme/
      adapter.yaml               # contracts/adapter.md
      doc.en.md
      doc.pt-BR.md
```

```yaml
# preset.yaml
presetSchema: 2
name: acme-factory
version: 1.0.0
motor: ">=0.44.0 <1.0.0"         # the first engine that reads adapters/ (the number is #108's)
```

The folder name is the adapter's `type`, and must equal the `type` in `adapter.yaml`
(`adapter-schema` otherwise).

## Stations and machines

Unchanged keys, wider meaning:

```yaml
# station front matter
writes: [update_issue, add_comment, transition_issue]   # operations of the target's kind
```

```yaml
# machine front matter
can: [update_issue, add_comment]                        # a subset of the station's writes
```

`writes` and `can` name operations of the kind of the plant's enabled external target. With the
`tracker` kind they are today's six writes, so no preset changes. Every operation they name must be
mapped by that target's adapter (`unmapped-operation`). Neither a station nor a machine can set an
operation's class or approval ([research R6](../research.md#r6-nothing-lowers-the-approval-of-an-irreversible-operation)).

## The plant

```yaml
# factory/factory.yaml (schemaVersion 4, unchanged)
targets:
  acme:
    type: acme                   # built-in, or the preset's adapters/acme
    mcpServer: acme-mcp
    mcpUrl: "https://mcp.example.com/acme"
    keyEnv: ACME_MCP_KEY
    project: DEMO
    approval: ask
```

`targets.<name>.operations` is reserved and refused (`plant-operations-reserved`).

## `preset-check`

- Loads every adapter in `adapters/` and applies the rules of
  [adapter.md](adapter.md#rules), whether or not a `compat/` plant uses it, and lists each adapter's
  reads (`preset-reads`).
- Runs the conformance suite (#59) against each adapter: every operation's call template, filled with
  the suite's batch writes, passes the adapter's own argument rules in the hook and leaves out nothing
  that was approved (`adapter-not-conformant`).
- `--previous`: an adapter removed (`adapter-removed`), an operation removed (`operation-removed`), or
  a guard lowered (`class-lowered`: a lower class, or, in the same class, `approval: ask` back to the
  board's approval, since the person no longer confirms each call) is incompatible (MAJOR); an adapter or an operation added, or a
  class raised, is compatible. A read added is listed apart, in any version (`adapter-reads-added`,
  a warning), so the preset's reviewer sees it.

`workcell doctor` checks the access with the adapter's `reads.access`, when it has one
([adapter.md](adapter.md)); `preset-check` checks its shape, not the read, which needs the network.

`validate` refuses only the adapter the plant's target uses: a broken adapter that no target uses
does not stop a plant.

## Compatibility

- A preset with no `adapters/` loads and generates as before.
- An engine older than #108 does not read `adapters/`: a plant with a preset adapter's type fails
  `validate` there (`unknown-type` at parse, as today), closed by default; `motor` keeps it from getting that
  far.
