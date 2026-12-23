---
id: refine
title: refine a Story
issueTypes: [Story]
receives: []
delivers: refined
writes: [update_issue, add_comment, transition_issue]
defaultMachine: grill-me
params:
  questionsPerRound:
    type: number
    default: 3
    description: how many questions the machine asks at a time
inspection:
  maxReturns: 2
  checks:
    - the problem is described from the user's point of view
    - the audience (who is affected) is named
    - there is a testable acceptance criterion
    - nothing from the issue's original text was dropped without the person deciding so
---
**Accepts** a new Story, with no factory state yet.

**Produces** the Story's revised description: problem, audience, what changes for the user and
the acceptance criteria. Writes the description on the issue itself and moves the status to the
`refined` state.

**How it works**: interviews the person in rounds of up to {questionsPerRound} questions until the
idea is settled, without proposing a technical solution. Asks instead of assuming.

**Inspection**: the inspector reads the proposed description and checks each item. If rejected, it
goes back to the machine with the reason.
