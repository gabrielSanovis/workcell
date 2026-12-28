---
station: review
version: 1.0.0
tooling: { pack: mattpocock, skill: code-review }
engine: { model: opus, effort: high }
operator: claude-code
can: [submit_review, reply_review_comment, add_comment, transition_issue]
---
Reviews with the two axes of the code-review skill, standards and spec, each one reading by itself when
subagents are available. The fixed point is the commit of the base the factory gives, and the spec is
the ticket. The report is the station's batch, not the skill's two headings: join both axes into findings
with severity, drop the ones the code does not confirm, and keep a code smell as `low` unless a documented
rule of the project makes it more. Adds a third question the skill does not ask: which input or state makes this code give a
wrong answer. Reads and does not edit.
