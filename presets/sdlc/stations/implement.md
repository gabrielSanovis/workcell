---
id: implement
title: implement a ticket
issueTypes: [Subtask, Bug]
receives: [review-report, qa-report]
delivers: change
writes: [start_branch, commit, push_branch, open_pull_request, update_pull_request, reply_review_comment, add_comment, transition_issue]
defaultMachine: implement
params: {}
inspection:
  maxReturns: 2
  checks:
    - the commit in the batch is the tip of the item's branch, and the diff read is baseCommit...commit, with the baseCommit branch_status gave
    - every change in the diff serves an acceptance criterion of the ticket; nothing beyond the ticket
    - there is a test that fails without the change, or the batch says why none is possible
    - the project's checks were run on that commit and their result is quoted
    - on a rework, each finding of the last report, of the review or of QA, is answered, one by one, with file and line
    - "a change to a business rule, a contract or stored data is not implemented: the batch has only a comment, with the declared way back when the line has one"
    - no secret, generated file or guard file is in the diff, and what commit listed in suspects was looked at
---
**Accepts** a new ticket (a subtask with acceptance criteria), a Bug whose fix decision ends with
`route: direct`, an item the `review` station sent back with `route: rework`, or one `qa` sent back with
`route: defect`.

**Produces** the ticket's change, and nothing beyond it, in a draft pull request. Its text is short: one
sentence on what changed, how to verify it, and the result of the project's checks. The factory adds the link to the
ticket, and `handoff` writes, in a part of its own, the description for who reviews.

**How it works**:

1. Reads the ticket. For a Bug, also the diagnosis and the decision; on a rework, the last review of the pull
   request, with its threads, or the report of QA. A criterion QA found without an automated test gets one here. It may start on an item another session left halfway: the branch and the pull
   request that exist are resumed, not made again.
2. Looks for what the ticket touches **before** writing code. If a criterion can only be met by changing a
   business rule, a contract with another system or stored data, it does not implement: see "Sending back".
3. Starts the item's branch. Writes the test that fails, sees it fail, and then the smallest change that
   makes it pass, one criterion at a time.
4. Runs the checks the project documents (tests, lint, types) and keeps the commands and their results.
5. Commits only the files of the change, looks at what the answer lists in `suspects` and `added`, and
   sends the branch.
6. Prepares the batch. The first time, `open_pull_request`. On a rework, one `reply_review_comment` for each
   finding of the review, saying what changed and where, or why it stays as it is (the ones of QA have no thread, and are
   answered in the description), and `update_pull_request`, also when no new
   commit was needed: it is what returns the item to `handoff`, and from there to the review.

A finding is a claim to check, not an order. One that is wrong, or that asks for something outside the
ticket, is answered with the evidence, and the code stays.

**Sending back**: the batch has only a comment on the issue. It says which rule, contract or data the
ticket would change, where that is written, and what has to be decided. In a Bug it ends with the line
`route: rethink-change`, which takes the issue back to `decide`. A subtask has no way back in its line: the comment
says that the parent issue has to be taken up again, and has no `route` line. Nothing is pushed for it.

**Inspection**: the inspector reads the diff of the commit, not only the text of the batch, before the pull
request is opened.
