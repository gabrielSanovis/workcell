import { translator } from './locale.js';

/**
 * Messages of `factory-repo` (`repo.mjs`): the descriptions of its tools and its refusals, which go back
 * to the agent. The names of the tools and the fields of the answers are contract and do not come here.
 */
export const en = {
  'repo.main.usage': 'unknown command: {command}. Use: serve\n',
  'repo.tool.issue': 'Key of the issue in the tracker (e.g. SHOP-12): the item the station is working on',
  'repo.tool.branchStatus.title': "State of the item's branch",
  'repo.tool.branchStatus.description':
    "Says how the item's branch is, here and on the remote, and the commit the base has on the remote now. It changes nothing in the branch or the files.",
  'repo.tool.branchDiff.title': "The change of the item's branch",
  'repo.tool.branchDiff.description':
    'Gives the diff of a commit of the item against the base, with the list of every file it changes in `files`. It works before the pull request exists. A long diff comes in pieces: while `next` is not null, call again with `from` equal to it. It changes nothing.',
  'repo.tool.branchDiff.commit': 'The full hash of the commit to read: the one in the batch, or the head of the pull request',
  'repo.tool.branchDiff.path': 'Only this file or folder, relative to the root of the repository; without it, the whole change',
  'repo.tool.branchDiff.from': 'Where the piece starts: the `next` of the previous answer',
  'repo.tool.startBranch.title': "Check out the item's branch",
  'repo.tool.startBranch.description':
    "Checks out the item's branch: creates it from the base of the remote, or resumes the one that exists. The factory works out the name. It needs a clean working tree and never discards a change.",
  'repo.tool.commit.title': "Commit on the item's branch",
  'repo.tool.commit.description':
    "Commits only the files of `paths` on the item's branch, with the factory's trailers. The answer lists in `added` the files a hook of the project put in, and in `suspects` the lines that may be a secret: look at them before the push.",
  'repo.tool.commit.station': 'Id of the active station (e.g. implement)',
  'repo.tool.commit.message': "The commit message; the factory's trailers go in by themselves",
  'repo.tool.commit.paths': 'Files or folders to commit, relative to the root of the repository; the whole repository is not accepted',
  'repo.tool.pushBranch.title': "Push the item's branch",
  'repo.tool.pushBranch.description':
    "Sends a commit the factory made to the item's branch on the remote, never with force. The remote and the branch are the plant's and the item's.",
  'repo.tool.pushBranch.commit': 'The full hash that `commit` answered',
  'repo.notConfigured': 'the generated {file} has no complete forge target: run workcell apply and commit the result',
  'repo.unknownStation': 'the station {station} does not commit in this factory',
  'repo.noKey': 'the board has no item with the key {issue} in the tracker: read the issue first',
  'repo.dirtyTree': 'the working tree has changes and the branch {branch} is not the one checked out. Nothing was done: commit or put them away first',
  'repo.branchDiverged': 'the branch {branch} here and the one on the remote have different commits. The factory does not use force: a person has to join them',
  'repo.branchTaken': 'the branch {branch} is of another item of the board ({item})',
  'repo.badBranch': 'the item cannot use the branch {branch}: it is the base or not a valid name',
  'repo.notOnBranch': 'the branch {branch} is not checked out: call start_branch first',
  'repo.invalidPath': 'invalid path: {path}. Give files or folders inside the repository, relative to its root, not the whole repository',
  'repo.guardFile': "these files hold the factory's guards and do not go in an item's commit: {files}. A person changes them in a pull request of its own",
  'repo.secret': 'there is a secret, or something with the shape of one, in {places}. Take it out; if it is a false alarm, a person makes the commit and the push',
  'repo.baseUnknown': 'the remote did not give the commit of the base {base}: {detail}',
  'repo.baseMissing': 'it has no such branch',
  'repo.reservedTrailer': "the message brings a Factory- line: the factory's trailers go in by themselves",
  'repo.emptyMessage': 'the commit message is empty',
  'repo.nothingToCommit': 'these paths have no change: {paths}',
  'repo.hookMoved': "a git hook of the project changed the item's commits during this one. Nothing was undone: a person has to look at the branch {branch}",
  'repo.notRecorded': 'the board does not have {commit} as a commit the factory made for this item',
  'repo.notInBranch': 'the commit {commit} is not on the branch {branch}',
  'repo.foreignCommit': "these commits do not have the factory's trailer of the item {issue}: {commits}. A person who commits by hand also pushes by hand",
  'repo.remoteMismatch': 'the remote origin must have exactly one address, of the repository {repository}; it has: {addresses}',
  'repo.addressRewritten': "git's configuration would send {address} somewhere else (insteadOf, pushInsteadOf or a remote with this name)",
  'repo.credentialInRemote': 'the address of the remote origin has a credential in it. Take it out and use a credential helper',
  'repo.pullRequestClosed': 'the pull request of the item is no longer open ({state})',
  'repo.git': 'git failed: {message}',
};

export type RepoMessageKey = keyof typeof en;

export const ptBR: Record<RepoMessageKey, string> = {
  'repo.main.usage': 'comando desconhecido: {command}. Use: serve\n',
  'repo.tool.issue': 'Chave da issue no tracker (ex.: SHOP-12): o item em que a estação está trabalhando',
  'repo.tool.branchStatus.title': 'Situação da branch do item',
  'repo.tool.branchStatus.description':
    'Diz como está a branch do item, aqui e no remoto, e o commit que a base tem no remoto agora. Não muda nada na branch nem nos arquivos.',
  'repo.tool.branchDiff.title': 'A mudança da branch do item',
  'repo.tool.branchDiff.description':
    'Dá o diff de um commit do item contra a base, com a lista de todos os arquivos que ele muda em `files`. Funciona antes de o pull request existir. Um diff longo vem em pedaços: enquanto `next` não for null, chame de novo com `from` igual a ele. Não muda nada.',
  'repo.tool.branchDiff.commit': 'O hash completo do commit a ler: o do lote ou a ponta do pull request',
  'repo.tool.branchDiff.path': 'Só este arquivo ou pasta, relativo à raiz do repositório; sem ele, a mudança inteira',
  'repo.tool.branchDiff.from': 'Onde o pedaço começa: o `next` da resposta anterior',
  'repo.tool.startBranch.title': 'Entrar na branch do item',
  'repo.tool.startBranch.description':
    'Entra na branch do item: cria a partir da base do remoto ou retoma a que já existe. O nome é calculado pela fábrica. Precisa da pasta de trabalho limpa e nunca descarta uma mudança.',
  'repo.tool.commit.title': 'Fazer commit na branch do item',
  'repo.tool.commit.description':
    'Faz commit só dos arquivos de `paths` na branch do item, com os trailers da fábrica. A resposta lista em `added` os arquivos que um hook do projeto incluiu e em `suspects` as linhas que podem ser um segredo: olhe-as antes do push.',
  'repo.tool.commit.station': 'Id da estação ativa (ex.: implement)',
  'repo.tool.commit.message': 'A mensagem do commit; os trailers da fábrica entram sozinhos',
  'repo.tool.commit.paths': 'Arquivos ou pastas do commit, relativos à raiz do repositório; o repositório inteiro não é aceito',
  'repo.tool.pushBranch.title': 'Enviar a branch do item',
  'repo.tool.pushBranch.description':
    'Envia um commit que a fábrica fez para a branch do item no remoto, nunca com force. O remoto e a branch são os da planta e do item.',
  'repo.tool.pushBranch.commit': 'O hash completo que o `commit` respondeu',
  'repo.notConfigured': 'o {file} gerado não tem um destino de forge completo: rode workcell apply e commite o resultado',
  'repo.unknownStation': 'a estação {station} não faz commit nesta fábrica',
  'repo.noKey': 'o board não tem um item com a chave {issue} no tracker: leia a issue primeiro',
  'repo.dirtyTree': 'a pasta de trabalho tem mudanças e a branch {branch} não é a atual. Nada foi feito: faça commit delas ou guarde-as antes',
  'repo.branchDiverged': 'a branch {branch} daqui e a do remoto têm commits diferentes. A fábrica não usa force: uma pessoa precisa juntá-las',
  'repo.branchTaken': 'a branch {branch} é de outro item do board ({item})',
  'repo.badBranch': 'o item não pode usar a branch {branch}: ela é a base ou não é um nome válido',
  'repo.notOnBranch': 'a branch {branch} não é a atual: chame start_branch primeiro',
  'repo.invalidPath': 'caminho inválido: {path}. Informe arquivos ou pastas de dentro do repositório, relativos à raiz, e não o repositório inteiro',
  'repo.guardFile': 'estes arquivos guardam as travas da fábrica e não entram no commit de um item: {files}. Uma pessoa os muda num pull request à parte',
  'repo.secret': 'há um segredo, ou algo com a forma de um, em {places}. Tire-o; se for alarme falso, uma pessoa faz o commit e o push',
  'repo.baseUnknown': 'o remoto não informou o commit da base {base}: {detail}',
  'repo.baseMissing': 'ele não tem essa branch',
  'repo.reservedTrailer': 'a mensagem traz uma linha Factory-: os trailers da fábrica entram sozinhos',
  'repo.emptyMessage': 'a mensagem do commit está vazia',
  'repo.nothingToCommit': 'estes caminhos não têm mudança: {paths}',
  'repo.hookMoved': 'um hook de git do projeto mudou os commits do item durante este. Nada foi desfeito: uma pessoa precisa olhar a branch {branch}',
  'repo.notRecorded': 'o board não tem {commit} como um commit que a fábrica fez para este item',
  'repo.notInBranch': 'o commit {commit} não está na branch {branch}',
  'repo.foreignCommit': 'estes commits não têm o trailer da fábrica do item {issue}: {commits}. Quem faz commit à mão também envia à mão',
  'repo.remoteMismatch': 'o remoto origin precisa ter exatamente um endereço, do repositório {repository}; ele tem: {addresses}',
  'repo.addressRewritten': 'a configuração do git mandaria {address} para outro lugar (insteadOf, pushInsteadOf ou um remoto com esse nome)',
  'repo.credentialInRemote': 'o endereço do remoto origin tem uma credencial. Tire-a e use um gerenciador de credenciais',
  'repo.pullRequestClosed': 'o pull request do item não está mais aberto ({state})',
  'repo.git': 'o git falhou: {message}',
};

export const tRepo = translator(en, ptBR);
