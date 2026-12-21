---
id: tickets
title: break into tickets
issueTypes: [Story, Epic, Bug]
receives: [specified]
delivers: ready
writes: [create_subtask, link_issues, add_comment, transition_issue]
defaultMachine: tickets-mattpocock
params:
  maxSliceSize:
    type: string
    default: one session
    description: the largest size accepted for a slice
inspection:
  maxReturns: 2
  checks:
    - each subtask has an acceptance criterion
    - all subtasks are linked to the parent issue
    - the blocks between subtasks do not form a cycle
    - no slice is larger than {maxSliceSize}
---
**Accepts** an issue with the spec written.

**Produces** subtasks of the issue, each a vertical slice with an acceptance criterion, linked by
blocks. Moves the issue's status to the `ready` state (ready for dev).

**How it works**: shows the list of subtasks and the blocks before creating any of them.

**Inspection**: the inspector checks the list before anything is created.
