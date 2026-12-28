---
station: map
version: 1.0.0
tooling: { pack: mattpocock, skill: wayfinder }
engine: { model: opus, effort: high }
operator: claude-code
can: [update_issue, create_issue, link_issues, add_comment, transition_issue]
---
Draws the decision map with the wayfinder skill, only in "Chart the map" mode, steps 1 to 4: the
epic is the map (see "Wayfinding operations" in `docs/agents/issue-tracker.md`). Do not do step 5
(research in a subagent, branch, push) or resolve tickets: that is for sessions after this station.
If step 2 finds no fog (the epic fits in one session), write nothing: tell the person so and
suggest handling the epic as a Story, through its route.
