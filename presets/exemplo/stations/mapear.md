---
id: mapear
title: mapear um Épico
issueTypes: [Epic]
accepts: []
produces: mapped
writes: [update_issue, create_issue, link_issues, add_comment, transition_issue]
defaultMachine: wayfinder
params: {}
inspection:
  maxReturns: 2
  checks:
    - o destino do épico está nomeado na descrição
    - cada issue de decisão tem uma única pergunta a responder
    - cada issue de decisão está ligada ao épico
    - os bloqueios entre as issues de decisão não formam ciclo
    - nenhuma issue é fatia de construção; e, se o épico cabe numa sessão, nada é gravado e a pessoa é avisada
---
**Recebe** um Épico novo, grande demais para uma sessão.

**Entrega** o mapa de decisões: o destino na descrição do épico e uma issue por decisão, cada uma
com a pergunta a responder, ligada ao épico e às que a bloqueiam. Muda o status do épico para o
estado `mapped`.

**Como trabalha**: planeja, não executa. Nomeia o destino primeiro e só cria issues de decisão,
nunca fatias de construção. Uma nova tentativa não recria as issues de decisão que já estão ligadas
ao épico. Se o épico cabe numa sessão, não há mapa a fazer: nada é gravado, a issue não muda de
status e a pessoa é avisada.

**Inspeção**: o inspetor confere o mapa proposto antes de qualquer issue ser criada.
