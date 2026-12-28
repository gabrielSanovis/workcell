---
id: map
title: map an Epic
issueTypes: [Epic]
receives: []
delivers: mapped
writes: [update_issue, create_issue, link_issues, add_comment, transition_issue]
defaultMachine: wayfinder
params: {}
inspection:
  maxReturns: 2
  checks:
    - the epic's destination is named in the description
    - each decision issue has a single question to answer
    - each decision issue is linked to the epic
    - the blocks between decision issues do not form a cycle
    - no issue is a build slice; and, if the epic fits in one session, nothing is written and the person is told
---
**Accepts** a new Epic, too big for one session.

**Produces** the decision map: the destination in the epic's description and one issue per
decision, each with the question to answer, linked to the epic and to the issues that block it.
Moves the epic's status to the `mapped` state.

**How it works**: plans, does not execute. Names the destination first and only creates decision
issues, never build slices. A retry does not recreate the decision issues already linked to the
epic. If the epic fits in one session, there is no map to make: nothing is written, the issue keeps
its status and the person is told.

**Inspection**: the inspector checks the proposed map before any issue is created.
