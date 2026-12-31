---
id: handoff
title: describe a change for who reviews and who tests it
issueTypes: [Subtask, Bug]
receives: [change, review-report, qa-report]
delivers: pr-description
writes: [pull_request_comment, update_pull_request, add_comment, transition_issue]
defaultMachine: handoff
params:
  qaBrief:
    type: string
    default: pull request
    description: "where the brief for QA goes: `pull request` (a comment in its conversation) or `issue` (a comment on the issue)"
inspection:
  maxReturns: 2
  checks:
    - the commit in the batch is the head of the pull request, and the diff read is the one of that commit against the base
    - "every file of the diff is in a change the description tells, and every change it tells is in the diff; the inspector goes through the list of files of the diff, one by one"
    - a change the ticket does not ask for is described like the others, and said to be outside the ticket
    - the reason links to the ticket, and to the spec or the decision when there is one
    - the commands to verify are the ones of the project, and nothing is said to have been run or tested that was not
    - a change to a business rule, a contract or stored data is a risk in the description and in the brief for QA
    - "the brief for QA names the commit of the batch, covers each acceptance criterion and says what is out of the scope of the test; it is in the {qaBrief}. Only when one of the same commit is already there and still holds, the batch has none and the answer says so"
    - "no marketing text: each sentence states a fact of the change or tells the reader what to do"
---
**Accepts** an item whose change `implement` just delivered in an open pull request, or one the `review` station
sent back with `route: redescribe`, or `qa` with `route: rebrief`, because the text and the change do not say the same.

**Produces** two texts about the same commit:

- **the description** (`pr-description`), for who reviews, in the station's own part of the text of the pull request:
  - *Summary*: what the change does, in one or two sentences;
  - *Reason*: why, with the link to the ticket, and to the spec or the decision;
  - *Changes by area*: each change with its files, tests included. No file of the diff is left out;
  - *How to verify*: the commands and what to see;
  - *Risks*: where a mistake would hurt, with file and line, the first points a reviewer should look at. With none, it says so and why;
  - *How to revert*: what undoing takes, stored data included;
- **the brief for QA** (`qa-brief`), for who tests by using the product: the commit, what changed for the user, why, the areas at
  risk, each acceptance criterion with how to see it, the data and accounts the test needs (what they have to be like, never a
  password), the environment, and what is out of the scope of the test. It goes where the parameter `qaBrief` says:
  `pull_request_comment` for the pull request, `add_comment` for the issue.

**How it works**:

1. Reads the pull request, the ticket, and the spec or the decision it comes from. After a `route: redescribe`, also the
   last review, and after a `route: rebrief`, the report of QA: each finding about the text is a claim to check against the diff.
2. Reads the whole diff of the head commit against the base, starting from the list of its files. **The diff is the
   source**: what the commits, the ticket or the text of `implement` say was done is checked there.
3. Groups the files by area and writes. A change nobody mentioned, or outside the ticket, is told as it is: hiding it
   is the worst thing this station can do. It does not judge the code: that is for `review`.
4. What is missing to test (data, an account, an environment) is asked to the person, or written as missing. It is not made up.
5. Prepares the batch, in this order: `update_pull_request` with the description, the brief for QA, and the transition when
   the product has a status of its own. The station ends when both texts are out: one that was refused or failed leaves the
   item where it was. After a `route: redescribe` or `route: rebrief`, the brief goes again only if what it says changed.
   With a new commit it always goes again: the board refuses a description without a brief of its commit.

It does not touch the code, nor the text others wrote in the pull request.

**Inspection**: the inspector reads the diff and compares both texts with it, file by file, before anything goes out.
