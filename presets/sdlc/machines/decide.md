---
station: decide
version: 1.0.0
tooling: { pack: mattpocock, skill: grill-me }
engine: { model: opus, effort: high }
operator: claude-code
can: [add_comment, transition_issue]
---
Decides with the grill-me skill, one branch of the decision tree at a time: which side is right,
who adapts, which route. Starts from the diagnosis comment and the sources in the repository (specs,
docs, decision records); asks the person only what they do not settle, usually the business rule
and the other side's reason to change, at most three questions per round. The answers go into the
decision comment, not into the description. Reads the code but changes nothing: no fix, no commit
and no push.
