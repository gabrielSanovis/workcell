---
name: qa-evidence
description: Collect the evidence of the results of a test, tied to the item, the commit and the environment, without real data. Used by the station qa.
---
# Evidence

Evidence lets someone who was not here see what you saw.

**Mandatory** for: an item that failed; every end-to-end and exploratory item; a visual change; the reproduction of a bug, before (on the base) and
after (on the commit). A unit or integration item that passed needs only the command and the counts of its suite.

**What to collect**, the smallest that shows it:

- a visual result: a screenshot, or a short video when the order of the steps matters;
- a service: the request and the response, with the status;
- a program: the command and the lines of the output that matter;
- a suite: the report of the runner, or the link of the run in the CI for the same commit.

**Each one says**: the item, the commit, the environment, and what to look at in it.

**Before it goes in the report, look at each one**, images included:

- only data made for the test. Names, documents, emails, addresses and cards of real people do not go, even from a shared environment;
- no password, key, token, cookie or `Authorization` header: replace the value with `[masked]`;
- when masking would hide what the evidence shows, repeat it with test data.

**Where it goes**: text goes in the report, in a code block. A file goes where the project keeps such files, such as the artifacts of the CI,
and the report has its link. A file that has no place to go stays on this computer: the report says its name, what it shows and that a person
has to attach it. Do not send it to any other service.
