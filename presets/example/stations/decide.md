---
id: decide
title: decide how to fix a Bug
issueTypes: [Bug]
receives: [ready]
delivers: ready
writes: [add_comment]
defaultMachine: decide
params: {}
inspection:
  maxReturns: 2
  checks:
    - "the cause is classified: our regression, intended change in another system, latent bug exposed by a change, business rule implemented wrong, or business rule that must change"
    - when the cause is a change in another system, the decision says whether the new behavior is correct per the business rule and cites the source (spec, documentation, product person)
    - rollback or a fix on the other side is recommended only if its change is wrong, never just because it came last
    - if our system depended on incorrect behavior, the decision lists the affected data and people
    - each option has its cost, and the consequences outside the code (stored data, people to guide, teams to warn) are listed
    - "the route is `direct` or `spec`; a `direct` route says why no business rule, contract or stored data changes"
    - "in doubt between the two routes, the decision picks `spec`"
---
**Accepts** a Bug diagnosed by the `diagnose` station (state `ready`, with the diagnosis comment,
or the diagnosis quoted in the description).

**Produces** a fix-decision comment on the issue, which answers how it should behave and who
adapts, not only what broke:

1. **Cause classification**: our regression; intended change in another system; latent bug that a
   change exposed; business rule implemented wrong; business rule that must change.
2. **Which side is right**, with evidence: the business rule (source: spec, documentation, product
   person) and the reason for the change on the other side (changelog, commit, the other team's
   ticket).
3. **Options with cost**: adapt on our side, ask the other side for a fix or a rollback, mitigate
   now and fix later.
4. **Consequences outside the code**: data already stored in the wrong state, people who need to be
   guided, other teams to warn.
5. **Recommended route**: `direct` (goes to implementation: a simple bug that changes no business
   rule, contract with another system or stored data, such as a non-critical validation, a wrong
   flow without critical impact or a visual fix) or `spec` (changes or clarifies a business rule,
   changes a contract between systems, needs a data fix, involves another team or has a large
   impact). For `spec`, the comment suggests opening a Story linked to this Bug, with the decision,
   to go through `refine`, `spec` and `tickets`.
6. **Recommendation**: the option and the route, in one sentence.

The issue keeps its status (`ready`): the route is a recommendation, and the person who approves
the batch takes the next step. So a Bug with the `spec` route stays in the same status ("ready for
dev") as a Bug that is only diagnosed: only the decision comment says it must not go to
implementation before the linked Story is specified. A state of its own for a decided Bug comes
when the route reaches implementation (stage 2 of issue #90).

**How it works**: reads the diagnosis comment and the repository; looks for the business rule in
the repository and in the issue before asking, and asks the person only what the sources do not
settle. Without a diagnosis that names a cause, in a comment or quoted in the description, it does not
decide: it says that the
`diagnose` station comes first and records nothing. No fix, no commit.

**Inspection**: the inspector checks the decision before the comment is written.
