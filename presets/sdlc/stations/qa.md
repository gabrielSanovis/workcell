---
id: qa
title: test a reviewed change
issueTypes: [Subtask, Bug]
receives: [review-report]
delivers: qa-report
writes: [pull_request_comment, add_comment, transition_issue]
defaultMachine: qa
params:
  qaReport:
    type: string
    default: pull request
    description: "where the report goes: `pull request` (a comment in its conversation) or `issue` (a comment on the issue, when `qa-report` has a status in the tracker)"
  suites:
    type: string
    default: the ones the project documents
    description: "the commands that run the project's test suites, separated by commas"
  tools:
    type: string
    default: the ones the project already has
    description: "what runs the end-to-end and exploratory items: a browser runner, an API client"
  accounts:
    type: string
    default: none
    description: "the names of the variables with the test accounts of the project, never a value"
inspection:
  maxReturns: 2
  checks:
    - the commit in the report is the head of the pull request, and the last review of it has no way back
    - "every acceptance criterion and every area at risk of the brief for QA has an item in the plan, with a result; the inspector goes through both lists, one by one"
    - "every acceptance criterion names the automated test that covers it, with its file, or is a finding: a missing test is never written here"
    - what is out of the scope of the test is written, with the reason
    - "in a Bug, the reproduction of the diagnosis is an item: it failed on the base and passes on the commit"
    - every item that failed, and every end-to-end or exploratory item, has its evidence, tied to the item, the commit and the environment
    - "a test that was skipped, not run or gave different results is reported as that, with its runs, and never as passed"
    - "a failed item or a criterion without a test ends the report with `route: defect`; when only the description or the brief is wrong, with `route: rebrief`; otherwise there is no route line"
    - "no evidence has real data, a password, a key or a token, and only test accounts were used"
---
**Accepts** an item whose change was reviewed in the forge, in a report without a way back.

**Produces** `qa-report`, about the commit the review read, in the {qaReport}:

- *Verdict*: one sentence, with the commit and the environment;
- *Plan and result*: a table with one line per item: what is checked, where it comes from (criterion, risk or reproduction),
  level (unit, integration, end-to-end or exploratory), the automated test that covers it, and the result: `passed`, `failed`,
  `flaky`, `skipped` or `not run`;
- *Out of scope*: what was not tested, and why;
- *Findings*: each one with the item, how to repeat it, what was expected and what happened;
- *Evidence*: for each item that needs it, what it is and where it is.

**How it works**, in three steps, each one with its skill:

1. **Plan.** Reads the ticket, the description of the pull request, the brief for QA and the last review; in a Bug, also the diagnosis
   and the decision. Writes one item per acceptance criterion and per area at risk, and what is out of scope.
2. **Check and run.** Looks for the automated test of each criterion, at the right level. Runs the suites ({suites}), and then
   the end-to-end and exploratory items (tools: {tools}). The working folder has to be at the commit of the report: when it is
   not, or has changes of its own, asks the person to put it there, since the station does not switch branches.
3. **Evidence.** Collects what shows each result, without real data, and ties it to its item.

Then reads the pull request again: with a new commit, there is no report about the old one, and the change goes to `review` first.
Prepares the batch: the report, `pull_request_comment` for the pull request or `add_comment` for the issue, and the transition when the
product has a status of its own.

**The scope is the one the plant declares.** Without an environment in the plant, it tests on this computer only. Production is never
one. A host that is refused is outside the scope: the item is `not run`, with the reason, and nobody looks for another way to it.
Only the test accounts of the project are used (variables: {accounts}). What is missing to test is asked to the person, or
written as missing.

**This station does not write tests nor code.** A criterion without an automated test is a finding, and who writes it is
`implement`, which goes through `handoff` and `review` again. Temporary scripts of an exploratory item stay out of the repository.

**How the report ends**: with `route: defect` when an item failed or a criterion has no automated test; with
`route: rebrief` when the change is right and only the description or the brief for QA is wrong; with both, `route: defect`. A
flaky, skipped or not run item is not a defect by itself: the report says it, and the person who approves the batch decides whether it
goes on. Without a way back there is no `route` line, and the item goes on to `merge`.

**Inspection**: the inspector compares the report with the ticket, the brief and the diff, item by item, before it is published.
