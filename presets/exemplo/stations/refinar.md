---
id: refinar
title: refinar uma Story
issueTypes: [Story]
accepts: []
produces: refined
writes: [update_issue, add_comment, transition_issue]
defaultMachine: grill-me
params:
  perguntasPorRodada:
    type: number
    default: 3
    description: quantas perguntas a máquina faz de cada vez
inspection:
  maxReturns: 2
  checks:
    - o problema está descrito do ponto de vista de quem usa
    - o público (quem é afetado) está nomeado
    - há critério de aceite que dá para testar
    - nada do texto original da issue foi perdido sem a pessoa decidir
---
**Recebe** uma Story nova, ainda sem estado da fábrica.

**Entrega** a descrição revisada da Story: problema, público, o que muda para quem usa e os
critérios de aceite. Grava a descrição na própria issue e muda o status para o estado `refined`.

**Como trabalha**: entrevista a pessoa em rodadas de até {perguntasPorRodada} perguntas até a
ideia fechar, sem propor solução técnica. Pergunta em vez de supor.

**Inspeção**: o inspetor lê a descrição proposta e confere cada checagem. Reprovada, volta para a
máquina com o motivo.
