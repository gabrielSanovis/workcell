---
id: decidir
title: decidir a correção de um Bug
issueTypes: [Bug]
accepts: [ready]
produces: ready
writes: [add_comment]
defaultMachine: decide
params: {}
inspection:
  maxReturns: 2
  checks:
    - "a causa está classificada: regressão nossa, mudança intencional em outro sistema, bug latente que uma mudança expôs, regra de negócio implementada errado ou regra de negócio que precisa mudar"
    - quando a causa é uma mudança em outro sistema, a decisão diz se o comportamento novo é o correto pela regra de negócio e cita a fonte (spec, documentação, pessoa de produto)
    - rollback ou correção do outro lado só é recomendado se a mudança dele estiver errada, nunca só porque ela veio por último
    - se o nosso sistema dependia de um comportamento incorreto, a decisão lista os dados e as pessoas afetados
    - cada opção tem o seu custo, e as consequências fora do código (dados gravados, pessoas a orientar, times a avisar) estão listadas
    - "a rota é `direta` ou `spec`; a rota `direta` diz por que não muda regra de negócio, contrato nem dado gravado"
    - "na dúvida entre as duas rotas, a decisão escolhe `spec`"
---
**Recebe** um Bug diagnosticado pela estação `diagnosticar` (estado `ready`, com o comentário de
diagnóstico, ou o diagnóstico citado na descrição).

**Entrega** um comentário de decisão de correção na issue, que responde como deveria ser e quem se
adequa, não só o que quebrou:

1. **Classificação da causa**: regressão nossa; mudança intencional em outro sistema; bug latente
   que uma mudança expôs; regra de negócio implementada errado; regra de negócio que precisa mudar.
2. **Qual lado está certo**, com evidência: a regra de negócio (fonte: spec, documentação, pessoa de
   produto) e o motivo da mudança do outro lado (changelog, commit, ticket do outro time).
3. **Opções com custo**: nos adequar, pedir correção ou rollback ao outro lado, mitigar agora e
   corrigir depois.
4. **Consequências fora do código**: dados já gravados no estado errado, pessoas que precisam ser
   orientadas, outros times a avisar.
5. **Rota recomendada**: `direta` (segue para a implementação: bug simples que não muda regra de
   negócio, contrato com outro sistema nem dado gravado, como uma validação não crítica, um fluxo
   errado sem impacto crítico ou um ajuste visual) ou `spec` (muda ou esclarece regra de negócio,
   muda contrato entre sistemas, exige corrigir dados, envolve outro time ou tem impacto grande).
   Na rota `spec`, o comentário sugere abrir uma Story ligada a este Bug, com a decisão, para passar
   por `refinar`, `spec` e `tickets`.
6. **Recomendação**: a opção e a rota, numa frase.

A issue não muda de status (`ready`): a rota é uma recomendação, e a pessoa que aprova o lote dá o
próximo passo. Por isso um Bug com rota `spec` fica no mesmo status ("pronta para dev") de um Bug só
diagnosticado: só o comentário de decisão diz que ele não vai para a implementação antes da Story
ligada ser especificada. Um estado próprio para Bug decidido vem quando o roteiro chegar à
implementação (etapa 2 da issue #90).

**Como trabalha**: lê o comentário de diagnóstico e o repositório; procura a regra de negócio no
repositório e na issue antes de perguntar, e pergunta à pessoa só o que as fontes não resolvem. Sem
um diagnóstico que aponte a causa, num comentário ou citado na descrição, não decide: diz que a estação `diagnosticar` vem
antes e não grava nada. Sem correção, sem commit.

**Inspeção**: o inspetor confere a decisão antes do comentário ser gravado.
