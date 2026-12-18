---
station: decidir
version: 1.0.0
tooling: { pack: mattpocock, skill: grill-me }
engine: { model: opus, effort: high }
operator: claude-code
can: [add_comment]
---
Decide com a skill grill-me, um galho da árvore de decisão por vez: qual lado está certo, quem se
adequa, qual rota. Parte do comentário de diagnóstico e das fontes do repositório (specs, docs,
registros de decisão); pergunta à pessoa só o que elas não resolvem, em geral a regra de negócio e
o motivo da mudança do outro lado, no máximo três perguntas por rodada. As respostas vão para o
comentário de decisão, não para a descrição. Lê o código mas não muda nada: sem correção, sem
commit e sem push.
