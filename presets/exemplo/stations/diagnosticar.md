---
id: diagnosticar
title: diagnosticar um Bug
issueTypes: [Bug]
accepts: []
produces: ready
writes: [update_issue, add_comment, transition_issue]
defaultMachine: diagnose
params: {}
inspection:
  maxReturns: 2
  checks:
    - há passos para reproduzir o problema
    - a causa aponta a evidência (arquivo, linha, log ou teste)
    - a correção proposta diz o risco e o que testar
    - sem reprodução, o comentário diz o que foi tentado e o que falta, e a issue não muda de status
---
**Recebe** um Bug novo.

**Entrega** um comentário de diagnóstico na issue: como reproduzir (o comando que fica vermelho),
a causa com evidência e a correção proposta com o risco e o teste que a confirma. Muda o status
para o estado `ready` (pronta para dev).

**Como trabalha**: reproduz antes de explicar. Lê o código do repositório e pode criar arquivos
temporários para reproduzir, mas termina com o repositório como encontrou: sem correção, sem
commit. Sem conseguir reproduzir, não inventa causa: comenta o que tentou e o que precisa (acesso,
log, passo a passo) e não muda o status.

**Inspeção**: o inspetor confere o diagnóstico antes do comentário ser gravado.
