---
id: tickets
title: quebrar em tickets
issueTypes: [Story, Epic]
accepts: [specified]
produces: ready
writes: [create_subtask, link_issues, add_comment, transition_issue]
defaultMachine: tickets-mattpocock
params:
  tamanhoMaximo:
    type: string
    default: uma sessão
    description: o maior tamanho aceito para uma fatia
inspection:
  maxReturns: 2
  checks:
    - cada subtarefa tem critério de aceite
    - todas as subtarefas estão ligadas à issue mãe
    - os bloqueios entre as subtarefas não formam ciclo
    - nenhuma fatia é maior que {tamanhoMaximo}
---
**Recebe** uma issue com a spec gravada.

**Entrega** subtarefas da issue, cada uma uma fatia vertical com critério de aceite, ligadas por
bloqueio. Muda o status da issue para o estado `ready` (pronta para dev).

**Como trabalha**: mostra a lista de subtarefas e os bloqueios antes de criar qualquer uma.

**Inspeção**: o inspetor confere a lista antes da criação.
