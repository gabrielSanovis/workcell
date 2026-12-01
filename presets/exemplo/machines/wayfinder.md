---
station: mapear
version: 1.0.0
tooling: { pack: mattpocock, skill: wayfinder }
engine: { model: opus, effort: high }
operator: claude-code
can: [update_issue, create_issue, link_issues, add_comment, transition_issue]
---
Desenha o mapa de decisões com a skill wayfinder, só no modo "Chart the map", passos 1 a 4: o
épico é o mapa (veja "Wayfinding operations" em `docs/agents/issue-tracker.md`). Não faça o passo 5
(pesquisa em subagente, branch, push) nem resolva tickets: isso fica para sessões depois desta
estação. Se o passo 2 não achar névoa (o épico cabe numa sessão), não grave nada: diga isso à
pessoa e sugira tratar o épico como uma História, pelo roteiro dela.
