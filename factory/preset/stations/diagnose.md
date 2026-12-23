---
id: diagnose
title: diagnose a Bug
issueTypes: [Bug]
receives: []
delivers: ready
writes: [update_issue, add_comment, transition_issue]
defaultMachine: diagnose
params: {}
inspection:
  maxReturns: 2
  checks:
    - there are steps to reproduce the problem
    - the cause points to the evidence (file, line, log or test)
    - the proposed fix states the risk and what to test
    - without a reproduction, the comment says what was tried and what is missing, and the issue keeps its status
---
**Accepts** a new Bug.

**Produces** a diagnostic comment on the issue: how to reproduce it (the command that goes red),
the cause with evidence, and the proposed fix with its risk and the test that confirms it. Moves
the status to the `ready` state (ready for dev).

**How it works**: reproduces before explaining. Reads the repository's code and may create
temporary files to reproduce, but leaves the repository as it found it: no fix, no commit. When it
cannot reproduce, it does not make up a cause: it comments on what it tried and what it needs
(access, logs, step by step) and keeps the status.

**Inspection**: the inspector checks the diagnosis before the comment is written.
