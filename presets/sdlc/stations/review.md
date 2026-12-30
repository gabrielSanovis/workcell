---
id: review
title: review a change
issueTypes: [Subtask, Bug]
receives: [pr-description]
delivers: review-report
writes: [submit_review, reply_review_comment, add_comment, transition_issue]
defaultMachine: review
params: {}
inspection:
  maxReturns: 2
  checks:
    - the report names the commit it read, and it is the head of the pull request
    - "each finding has severity, file and line, and says the problem, the consequence and what to do; one about the text of the pull request has no line, and quotes the sentence or names what is missing"
    - a change outside the ticket is a finding of high severity
    - "the description of the pull request was compared with the diff, both ways: a change it does not mention, and a statement the diff contradicts, are findings of high or medium severity"
    - the risks the description cites were the first points looked at, and the verdict says what was found in each
    - each finding of the previous review was checked; one still open is answered in its thread, not opened again
    - the state of the checks is the one of that commit; pending or missing is not passing
    - "with a finding of high or medium severity, the report ends with `route: rework`; with `route: redescribe` when all of them are only about the text of the pull request; or with the declared way back to decide when one touches a business rule, a contract or stored data that the ticket did not decide to change"
    - nothing in the report says the pull request is approved
---
**Accepts** an item whose change is in an open pull request, with the description `handoff` wrote. It should run
in a session of its own: whoever wrote the change, or its description, reads what they meant to write.

**Produces** one review on the pull request, tied to the commit it read: a short verdict and one comment per
finding, at its line. The review only comments. It never approves nor asks for changes in the forge: a person
decides the merge. A review made in the session that made the change or described it does not count for a merge by
the factory.

**How it works**:

1. Reads the ticket, then the pull request, its checks and its reviews with their threads.
2. Reads the whole diff of the head commit against the base, and the code around it as it is in that commit:
   the files in the working folder may be of another branch.
3. Starts at the risks the description cites. Then looks at three things apart: whether the change does what the ticket
   asks, all of it and only it; whether it is right, with the cases the tests do not cover; and whether the description
   says what the diff does, file by file, both ways.
4. Checks each candidate against the code before it becomes a finding. What cannot be shown with a file
   and a line, or with the criterion that was not met, is left out.
5. On a second review, goes over the findings of the previous one: what is solved is said in the verdict; what is
   still open is answered in its own thread.
6. Reads the pull request again right before the batch: with a new commit, the review starts over from it.

**The description is a claim, not evidence.** When it says one thing and the diff does another, the ticket, the spec and the
decision settle which side is wrong. If the code is, the finding is on its line and the change goes back to `implement`. If
the text is, or it leaves out a change that belongs there, the finding is about the text and goes back to `handoff`.

**Severity**: `high` breaks a criterion, loses or exposes data, or is outside the ticket; `medium` is a wrong behavior in a
case that will happen, or a description that does not say what the diff does; `low` is worth fixing and blocks
nothing. A clean change gets a review without findings: none is made up to fill it.

**How the report ends**: with a `high` or `medium` finding, the last line is `route: rework`. When all the findings of
those severities are only about the text of the pull request, it is `route: redescribe`: the code stays, and `handoff`
writes the text again. In a Bug, when a finding shows that the fix changes a business rule, a contract or stored data, it is `route: rethink-review`,
which goes back to `decide`; a subtask keeps `route: rework`, and the finding says that the parent issue has to be
taken up again. With only `low` findings, or none, there is no `route` line, and the item
goes on to `merge`.

**Inspection**: the inspector reads the diff and the pull request, and checks each finding before the review
is published.
