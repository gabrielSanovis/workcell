---
id: spec
title: write the spec
issueTypes: [Story, Epic, Bug]
receives: [refined, mapped]
delivers: specified
writes: [update_issue, add_comment, transition_issue]
defaultMachine: spec-mattpocock
params: {}
inspection:
  maxReturns: 2
  checks:
    - "the spec has the six sections: problem, solution, stories, decisions, tests and out of scope"
    - each story has a testable criterion
    - the out of scope section is not empty
---
**Accepts** a refined Story or a mapped Epic, or a Bug whose fix decision (`decide`) ends with
`route: spec`: the spec then starts from the decision, which says which business rule, contract or
stored data changes.

**Produces** the spec in the issue's description, with the six sections: problem, solution,
stories, decisions, tests and out of scope. Moves the status to the `specified` state.

**How it works**: synthesizes what the issue and the conversation already have; does not interview
again.

**Inspection**: the inspector checks the spec before it is written.
