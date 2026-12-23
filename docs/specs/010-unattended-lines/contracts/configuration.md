# Contract: triggers, watchers and `serve` in the plant and the preset

Only what changes from [007/contracts/configuration.md](../../007-plant-products/contracts/configuration.md)
and [007/contracts/preset.md](../../007-plant-products/contracts/preset.md). `schemaVersion` stays 4 and
`presetSchema` stays 2 ([research R13](../research.md#r13-event-origins-bring-a-product-not-an-issue)).

## `factory/factory.yaml`

```yaml
schemaVersion: 4
name: shop

origins:
  jira: { target: jira, trigger: manual }        # exactly one manual origin, as today
  signoz:
    trigger: event
    adapter: webhook                             # POST /hooks/signoz
    delivers: alert
    auth: { scheme: hmac-sha256, header: X-Signature, prefix: "sha256=", secretEnv: SIGNOZ_WEBHOOK_SECRET }
    filter: { labels.severity: [critical] }
    dedupe: { key: { path: fingerprint }, window: 24h }
    fields: { summary: annotations.summary, version: labels.version }

products:
  incident: { lives: { jira: { status: "Open" } } }
  security-report: { lives: { local: { column: "Security" } } }     # only on the board (#80)

# New block: what the project binds to the preset's lines, by name.
lines:
  # alert needs no entry here: the watcher below wakes it. Without a watcher:
  # alert: { when: [{ event: signoz }] }
  watch: { when: [{ schedule: "0 6 * * 1", timezone: America/Sao_Paulo }, manual] }
  security:                                      # #80
    when: [{ schedule: "0 3 * * 1" }, { delivered: release }, manual]
    approvers: [ana]
    scope:
      hosts: [staging.shop.example, api.staging.shop.example]   # test environments only
      accountsEnv: [LAB_USER, LAB_PASSWORD]

watchers:                                        # #79
  production:
    observes: release
    signals: { origin: signoz, filter: { labels.env: [production] } }
    triggers: alert
```

An origin wakes a line in one way only: `when: event` and a watcher on the same origin for the same line are
`duplicate-trigger`. The example leaves out the products and the line that deliver `release` (#77).

### `serve`

```yaml
serve:
  ref: main                          # the only ref a run is made from
  listen: { host: 127.0.0.1, port: 8787 }
  url: https://factory.shop.example  # only in the cloud: where people's boards reach it
  timezone: America/Sao_Paulo
  concurrency: 2
  approvers:
    ana: { publicKey: "ed25519:MCowBQYDK2VwAyEA..." }
  readers: {}                        # same format; read the board, approve nothing
  approval: { expiresIn: 72h }
  limits: { runsPerHour: 6, maxPending: 100 }     # and usdPerDay, below
  notify: { urlEnv: FACTORY_NOTIFY_URL }
```

Defaults: `concurrency` 2, `approval.expiresIn` 72h, `limits.runsPerHour` 6, `limits.maxPending` 100 and:

| Key | Default | Notes |
|---|---|---|
| `limits.usdPerDay` | **5** | **provisional**: the owner will confirm the number. This is the only place where it is written. An estimate from the tokens, not a charge ([R17](../research.md#r17-cost-and-time)) |

## Preset

```yaml
# preset.yaml
products:
  alert: {}
  vulnerability: { visibility: restricted }
lines:
  bug: { type: Bug, stations: [diagnose, decide], delivers: ready }          # as today
  alert: { receives: alert, stations: [triage-alert, open-incident], delivers: incident }
  watch: { receives: [], stations: [upstream-watch], delivers: signal }
```

```yaml
# machines/triage-alert.md
unattended: true
```

- A line has `type` or `receives`, never both (`invalid-value`) or neither (`required-field`).
- Its first station `receives` the line's product. `issueTypes` does not apply to a line that receives a
  product: a station used only there has `issueTypes: []`.
- `when`, `origin`, `approvers` and `scope` in the preset are refused with a message that points to the
  plant.
- `preset-check`: a new line, or `unattended` going to `true`, is a MINOR. `unattended` going to `false`, or
  another `receives`, is a MAJOR.

## Rules

Errors, unless marked.

| Code | When |
|---|---|
| `webhook-without-auth` | an event origin without `auth`, or without `secretEnv` |
| `single-origin` | zero or two manual origins (its meaning now) |
| `unknown-origin`, `unknown-line`, `unknown-product` | `when`, `watchers` or `lines` name something that does not exist |
| `product-without-origin` | a line `receives` a product that no origin and no line delivers |
| `implicit-line-dependency` | a station takes another line's product and its line does not declare `receives` |
| `invalid-trigger` | the trigger does not bring what the line takes: `event` whose product is not its `receives`, `delivered` on a line with `type`, any automatic trigger on a line with `type`, `schedule` on a line whose product only an event origin brings (one that another line delivers takes the last delivery) |
| `invalid-schedule` | not five fields, an impossible date, an unknown time zone, or more often than every 5 minutes |
| `line-without-trigger` | a line with `receives` that the plant gives no `when` and no watcher (warning: a preset may bring lines the project does not use) |
| `unused-origin` | an event origin that no line and no watcher uses (warning) |
| `duplicate-trigger` | the same origin wakes the same line twice |
| `trigger-cycle` | `delivered` triggers that come back to the same line |
| `station-needs-person` | a line with an automatic trigger has a station whose machine is not `unattended`; or an `unattended` machine can do an operation of git or of a forge ([R19](../research.md#r19-with-the-repository-target-of-76)) |
| `unattended-without-limits` | such a station without both limits, `minutesPerRun` and `usdPerRun` |
| `budget-never-fits` | a station of such a line has `usdPerRun` greater than `serve.limits.usdPerDay`, declared or default |
| `approvers-required` | a line with an automatic trigger can do an external write, and there are no approvers. `workcell run` checks the same for any line it starts |
| `unknown-approver`, `invalid-approver-key` | a name out of the list; a key that is not Ed25519 |
| `irreversible-unattended` | such a line can do an irreversible write (warning: it will stop there for a person) |
| `unknown-watched-product` | `observes` a product no line delivers |
| `scope-too-wide` | a name with `*`, an address, `localhost` |
| `production-scope` | a host with `production: true`: reserved, testing production is a later step ([R15](../research.md#r15-the-scope-of-a-line-is-the-sandbox-of-its-runs)) |
| `scope-widened-by-settings` | the project's settings add hosts to a line with a scope |
| `restricted-place` | a restricted product has a place in an external target without `restricted: true` |

`secret` (today's rule) covers `secretEnv`, `urlEnv` and `accountsEnv`: a value there is refused.
