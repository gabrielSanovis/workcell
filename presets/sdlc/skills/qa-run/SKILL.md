---
name: qa-run
description: Check that each criterion has an automated test at the right level, then run the suites and the items of the test plan. Used by the station qa.
---
# Check and run

## The tests that exist

For each acceptance criterion, find the automated test that covers it, and read it:

- it exercises the behavior of the criterion, and not only the code around it;
- it would fail if the criterion stopped being true. A test that asserts nothing about it does not cover it;
- it is at a level that can see the problem: a rule between two services is not covered by a unit test of one of them.

Write the file and the name of the test in the item. **Without one, the item is a finding: "no automated test covers this criterion", with the
level it should have.** Do not write the test, even a short one.

## Running

1. Check that the working folder is at the commit (`git rev-parse HEAD`) and has no change of its own (`git status`). If not, ask the
   person to put it there, and wait: what runs has to be the code of the report. Do not switch branches or discard anything.
   When the base is needed, take its files to a temporary folder outside the repository, with `git show <base>:<file>`.
2. Run the project's suites whole, as the project documents them. Keep the command, how it ended and the counts, skipped ones included.
3. Run the end-to-end and exploratory items in the environment of the plan. In a shared environment, create your own data and take it out at the end.
4. **When something fails, run that item again, up to two times.** Same result: `failed`. Different results: `flaky`, with the result of
   every run. A test that passed only after a retry is `flaky`, never `passed`.
5. For a failure, check whether it also happens on the base. If it does, it is not of this change: say so in the finding.

## The result of an item

| Result | When |
|---|---|
| `passed` | it ran on this commit and what was expected was seen, every time |
| `failed` | it ran and something else was seen |
| `flaky` | the runs did not agree |
| `skipped` | the suite itself skips it |
| `not run` | it could not run; the reason goes with it |

What you did not run is never `passed`, however simple the code looks.
