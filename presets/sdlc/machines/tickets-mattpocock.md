---
station: tickets
version: 1.0.0
tooling: { pack: mattpocock, skill: to-tickets }
engine: { model: sonnet, effort: medium }
operator: claude-code
can: [create_subtask, link_issues, add_comment, transition_issue]
---
Breaks the spec into vertical slices with the to-tickets skill.
