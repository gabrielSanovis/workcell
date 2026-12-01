---
station: diagnosticar
version: 1.0.0
tooling: { pack: mattpocock, skill: diagnosing-bugs }
engine: { model: sonnet, effort: medium }
operator: claude-code
can: [add_comment, transition_issue]
---
Diagnostica com a skill diagnosing-bugs, só até a fase 4 (instrumentar): a fase 5 (correção e
teste de regressão) vira a correção proposta no comentário, com o teste que a confirmaria. O loop de
reprodução pode criar arquivos temporários e logs marcados; antes do lote, apague tudo e confira com
`git status` que o repositório ficou como estava. Nada de commit nem push.
