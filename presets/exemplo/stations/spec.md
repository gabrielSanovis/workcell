---
id: spec
title: escrever a spec
issueTypes: [Story, Epic]
accepts: [refined, mapped]
produces: specified
writes: [update_issue, add_comment, transition_issue]
defaultMachine: spec-mattpocock
params: {}
inspection:
  maxReturns: 2
  checks:
    - "a spec tem as seis seções: problema, solução, histórias, decisões, testes e fora de escopo"
    - cada história tem critério que dá para testar
    - a seção fora de escopo não está vazia
---
**Recebe** uma Story refinada ou um Épico mapeado.

**Entrega** a spec na descrição da issue, com as seis seções: problema, solução, histórias,
decisões, testes e fora de escopo. Muda o status para o estado `specified`.

**Como trabalha**: sintetiza o que a issue e a conversa já têm; não entrevista de novo.

**Inspeção**: o inspetor confere a spec antes de gravar.
