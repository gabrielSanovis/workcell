---
station: diagnose
version: 1.0.0
tooling: { pack: mattpocock, skill: diagnosing-bugs }
engine: { model: sonnet, effort: medium }
operator: claude-code
can: [add_comment, transition_issue]
---
Diagnoses with the diagnosing-bugs skill, only up to phase 4 (instrument): phase 5 (fix and
regression test) becomes the proposed fix in the comment, with the test that would confirm it. The
reproduction loop may create temporary files and marked logs; before the batch, delete them all and
check with `git status` that the repository is as it was. No commit and no push.
