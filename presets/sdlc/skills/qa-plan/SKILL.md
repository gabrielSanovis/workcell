---
name: qa-plan
description: Write the test plan of a change that was reviewed, with its scope, before anything runs. Used by the station qa.
---
# Test plan

The plan says what has to be true for the change to be good, and how each thing will be checked. Nobody runs anything until it is written.

1. **List the sources**, one by one: each acceptance criterion of the ticket, each area at risk of the brief for QA, each risk of the
   description of the pull request. In a bug, also the reproduction of the diagnosis.
2. **Write one item per source.** Two sources may share an item only when one check answers both, and the item names the two. Each item has:
   - what is checked, as something that can be seen: "an order without items is refused with the message X", not "validation works";
   - its source;
   - its level: `unit` for a rule in one place, `integration` for parts that talk to each other, `end-to-end` for a path of who uses
     the product, `exploratory` for what only a person's look finds. Choose the lowest one that can really fail when the item is wrong;
   - the data and the account it needs, and the environment.
3. **Add the cases next to each criterion**: the empty value, the limit and the one after it, the repeated action, the one without permission.
   Only the ones this change can break.
4. **A bug has one mandatory item**: the steps of the diagnosis. They have to fail on the base and pass on the commit.
5. **Write what is out of scope**, with the reason: what the ticket leaves out, what the environment does not have, what another ticket covers.
   Something left out because it is hard to test is written as that.

The plan is ready when every source has an item, and every item says what would make it fail.
