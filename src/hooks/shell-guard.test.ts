import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIND_RUNNER, POWERSHELL_RUNNERS, UNIX_RUNNERS, WINDOWS_RUNNERS } from '../util/shell-runners.js';
import { namesProgram, shellAnswer, type ForgeShell, type ShellAnswer, type ShellDialect } from './shell-guard.js';

/** A forge the engine does not know: its program and its reads come only from the parameter. */
const ACME: ForgeShell = { program: 'acme', reads: ['change view', 'change diff', 'build view'] };
/** The forge of the contract's examples, as its adapter declares it. */
const GH: ForgeShell = { program: 'gh', reads: ['pr view', 'pr diff', 'pr checks', 'pr list', 'pr status', 'run view', 'run list', 'repo view'] };
const BOTH: ShellDialect[] = ['posix', 'powershell'];

function check(expected: ShellAnswer, commands: string[], dialects: ShellDialect[] = BOTH, forge: ForgeShell = ACME): void {
  for (const dialect of dialects) for (const cmd of commands) assert.equal(shellAnswer(cmd, dialect, forge), expected, `${dialect}: ${cmd}`);
}

// The table of docs/specs/009-repository-forge/contracts/guards.md, row by row, in Bash and in PowerShell.

test('shell guard: the git subcommands that only read', () => {
  const names = ['status', 'diff', 'log', 'show', 'blame', 'grep', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'cat-file', 'merge-base', 'describe', 'shortlog', 'for-each-ref', 'check-ignore', 'version', 'help'];
  check('read', names.flatMap((name) => [`git ${name}`, `git ${name} --x a`, `git -C dir --no-pager ${name}`, `git.exe ${name}`]));
  check('read', ['git --version', 'git --help', 'git --git-dir=x status', 'git --git-dir x --work-tree y status', 'git log --oneline -5 HEAD~3', 'git show HEAD@{1}', 'git log -- push', 'git diff > out.txt 2>&1']);
});

test('shell guard: branch, tag, remote, config, stash and worktree read when they only list', () => {
  check('read', [
    ...['git branch', 'git branch -a', 'git branch -vv', 'git branch -av', 'git branch --show-current', 'git branch --list "x*"', 'git branch -l x', 'git branch --contains HEAD', 'git branch --merged main', 'git branch --sort=-committerdate', 'git branch --sort -committerdate --format "%(refname)"'],
    ...['git tag', 'git tag -l', 'git tag --list "v*"', 'git tag -n3', 'git tag --points-at HEAD', 'git tag --sort=-v:refname'],
    ...['git remote', 'git remote -v', 'git remote show origin', 'git remote get-url origin'],
    ...['git config --list', 'git config -l --show-origin', 'git config --get user.name', 'git config --global --get-all x.y', 'git config list', 'git config get user.name', 'git config user.name', 'git config --file x user.name'],
    ...['git stash list', 'git stash show -p', 'git worktree list', 'git worktree list --porcelain'],
  ]);
});

test('shell guard: add, restore, mv and rm touch the working tree, like an edit', () => {
  check('read', ['git add .', 'git add -A', 'git restore x', 'git restore --staged x', 'git mv a b', 'git rm --cached x']);
});

test('shell guard: what changes this computer\'s repository is local', () => {
  const names = ['commit', 'merge', 'rebase', 'reset', 'checkout', 'switch', 'cherry-pick', 'revert', 'fetch', 'pull', 'clean', 'init', 'clone', 'apply', 'am', 'update-ref'];
  check('local', names.flatMap((name) => [`git ${name}`, `git ${name} a b`, `git -C dir ${name} -q`]));
  check('local', [
    ...['git branch x', 'git branch -v x', 'git branch -D x', 'git branch -m a b', 'git branch --set-upstream-to=origin/x', 'git branch --edit-description', 'git branch -f main HEAD'],
    ...['git tag v1', 'git tag -a v1 -m x', 'git tag -d v1', 'git remote add x y', 'git remote set-url origin y', 'git remote -v update', 'git remote remove x'],
    ...['git config user.name x', 'git config --global user.name x', 'git config --unset x.y', 'git config set x.y z', 'git config edit', 'git config -e', 'git config --add x.y z'],
    ...['git stash', 'git stash push', 'git stash pop', 'git stash -u', 'git worktree add ../x', 'git worktree remove x', 'git worktree'],
  ]);
  check('local', ['git branch $x', 'git tag "$x"', 'git stash $x']);
});

test('shell guard: any other git is remote', () => {
  check('remote', ['git push', 'git push origin HEAD --force', 'git send-pack x', 'git subtree push', 'git lfs push', 'git submodule foreach ls', 'git my-alias', 'git ls-remote', 'git bisect run x', 'git filter-branch', 'git', 'git --unknown status', 'GIT push', 'git-push origin', '/usr/lib/git-core/git-push']);
  check('remote', ['git $x', 'git "$x" status', 'g"i"t push', "g'i't push", 'git pu"sh"']);
});

test('shell guard: an option that makes git run another program is remote, even in a read', () => {
  check('remote', ['git -c core.pager=x log', 'git -c alias.st=push st', 'git --config-env=a=b status', 'git --config-env a=b status', 'git --exec-path=x status', 'git --exec-path']);
  check('remote', ['git grep -O x', 'git grep -Oless x', 'git grep -nO x', 'git grep --open-files-in-pager=sh x', 'git grep --open x']);
  check('read', ['git grep -eTODO', 'git grep --only-matching x', 'git grep x -- -O']);
  check('remote', ['git rebase -x "make" main', 'git rebase --exec "git push" main', 'git rebase --exec=ls', 'git clone -u x y', 'git clone -c a=b y', 'git clone --config a=b y', 'git fetch --upload-pack=x', 'git pull --upload-pack x', "git clone 'ext::sh -c x'"]);
  check('local', ['git rebase -i main', 'git fetch -u origin', 'git clone --depth 1 https://x.example/y.git']);
});

test('shell guard: a variable that changes git is remote, before the command or apart', () => {
  check('remote', ['GIT_SSH_COMMAND=x git status', 'GIT_DIR=y git log', 'PAGER=x git log', 'A=1 GIT_EDITOR=x ls', 'GIT_SSH=x', 'GIT_PAGER="sh -c x" git log', 'GIT_PAGER=$x git log', 'export GIT_SSH=x', 'export A=1 PAGER=less', 'export GIT_SSH', 'declare -x GIT_SSH=x', 'env GIT_SSH=x git status', 'sudo GIT_SSH=x git status', 'GIT_SSH+=x'], ['posix']);
  check('remote', ['$env:GIT_SSH_COMMAND = "x"; git status', "$env:PAGER='less'", '$Env:git_dir = $x', '${env:GIT_SSH}="x"', 'Set-Item Env:GIT_SSH x', 'Set-Item -Path Env:\\GIT_SSH -Value x', '$env:GIT_X = git status'], ['powershell']);
  check('remote', ['cmd /c "set GIT_SSH=x&& git status"', 'cmd /c "set PAGER=x"']);
  check('read', ['GIT_PAGER=cat git log', 'PAGER=cat git log', 'GIT_TERMINAL_PROMPT=0 git status', 'env GIT_PAGER=cat git log', 'export GIT_PAGER=cat', 'FOO=1 git status', 'FOO=git ls', "FOO='git push'"], ['posix']);
  check('read', ["$env:GIT_PAGER = 'cat'; git log", '$env:PAGER="cat"', '$env:GIT_TERMINAL_PROMPT=0', '$env:FOO = 1; git status', '$env:GIT_PAGER'], ['powershell']);
});

test("shell guard: the forge's program, with the reads of its adapter", () => {
  check('read', ['acme change view', 'acme change view 1 --json x', 'acme.exe build view 3', '/usr/bin/acme change diff 1', 'ACME change view']);
  check('remote', ['acme', 'acme change', 'acme change open', 'acme api x', 'acme change merge 1', 'acme -R x change view', 'acme change $x', '"C:\\Program Files\\Acme\\acme.exe" change merge 1', './acme api x']);
  for (const dialect of BOTH) {
    assert.equal(shellAnswer('acme change merge 1', dialect), 'read', 'without a forge, it is a program like any other');
    assert.equal(shellAnswer('acme change merge 1', dialect, GH), 'read');
    assert.equal(shellAnswer('acme change x', dialect, { program: 'acme', reads: [] }), 'remote');
  }
});

test('shell guard: what cannot be read is unknown', () => {
  check('unknown', ['eval "git push"', 'eval ls', 'iex "git push"', 'Invoke-Expression "git push"', 'INVOKE-EXPRESSION $x', 'echo "git push" | iex', 'powershell -EncodedCommand ZwBpAHQA', 'pwsh -enc ZwBpAHQA', 'powershell -nop -e ZwBpAHQA', 'powershell -ec x']);
  check('unknown', ['$x push', '"$x" push', 'cmd=git; $cmd push', '${x} push', '$(echo git) push', '`echo git` push', '$1 push', "$'\\x67it' push", 'gi? push', '/usr/bin/gi* push', '{git,push}'], ['posix']);
  check('unknown', ['& $x push', '& "$x" push', '. $x push', "$x = 'git'; & $x push", "& ('gi' + 't') push", '& $(x) push', '$x.Invoke()', "[scriptblock]::Create('x')", 'git status; $f.Invoke()'], ['powershell']);
  check('unknown', ['bash <<EOF\ngit push\nEOF', 'sh -s <<< "git push"', 'bash <<< "git push"', 'echo "git push" | bash', 'echo x | sh -s', 'bash < x.sh', 'cat <<EOF | sh\ngit push\nEOF', 'bash <(echo x)', 'source <(echo x)', 'cat <<EOF\nno end'], ['posix']);
  check('unknown', ['echo "git push', "echo 'git push", 'echo $(ls', 'git status "', 'ls "a'], BOTH);
  check('unknown', ['echo `ls', 'echo ${x', '(cat <<EOF)\nit\'s\nEOF\necho x', 'echo $(case x in\na) echo;; esac)'], ['posix']);
  check('unknown', ['<# no end', "@'\nx", 'git status --% " | git push'], ['powershell']);
  check('unknown', ['git status '.repeat(1) + '$('.repeat(100) + ')'.repeat(100)]);
});

test('shell guard: a program that runs no other gets its arguments as data', () => {
  const quoted = ['cat', 'cd', 'cut', 'echo', 'grep', 'head', 'ls', 'printf', 'pwd', 'rg', 'tail', 'test', 'wc', 'Get-Content', 'Get-ChildItem', 'Select-String', 'Write-Output'];
  check('read', quoted.flatMap((name) => [`${name} "git push"`, `${name} 'acme api'`, `${name} git push`, `${name} acme change merge`]));
  check('unknown', ['rg --pre sh x', 'rg --pre=git x', 'rg --hostname-bin x y']);
  check('read', ['rg --pre-glob x y', '[ -d .git ]', '[[ $x == "git push" ]]'], ['posix']);
});

test('shell guard: another program that names git or the forge is unknown', () => {
  check('unknown', ['find . -exec git push \\;', 'ssh host "git push"', 'watch git push', 'docker exec x git push', 'node notes.js "git push"', "python -c \"os.system('git push')\"", 'make push TOOL=git', 'tool /usr/bin/git', 'tool "C:\\x\\git.exe"', 'ssh host acme api', "ssh host g'i't push", 'alias g=git', 'start git push', 'fish -c "git push"', 'trap "git push" EXIT', './scripts/lint.sh "git push"', 'npx -c "git push"']);
  check('unknown', ['python - <<EOF\nos.system("git push")\nEOF', 'node -e "$(git status)"'], ['posix']);
  check('unknown', ['Start-Process git push', 'saps git', "Start-Process -FilePath 'git' -ArgumentList 'push'"], ['powershell']);
});

test('shell guard: anything else is a read', () => {
  check('read', ['', '   ', 'npm test', 'npm run release', 'node x.js', 'bash scripts/x.sh', 'pwsh -File x.ps1', 'pwsh x.ps1', 'cat .gitignore', 'tool .gitignore', 'pip install git+https://x.example/y', 'find . -name "*.ts"', 'digit push', 'legit', 'tool github.com', 'ls > git', '# git push', 'npm test # git push', "ls # it's"]);
  check('read', ['if ($LASTEXITCODE -ne 0) { git status }', 'git status; $LASTEXITCODE', '$x = git status', "$x = 'git push'", '$x = "git push"', "$x = @'\nit's a git push\n'@", '<# git push #> ls', '1..3 | % { git show $_ }', 'if ($?) { git log }'], ['powershell']);
  check('read', ['for x in git push; do ls; done', 'case $x in git) ls;; esac', 'while true; do git status; done', 'x=$(git rev-parse HEAD)', 'ls 2>/dev/null && pwd', '((i++))'], ['posix']);
});

// What the reader sees through

test('shell guard: chained commands, and the worst decides', () => {
  check('remote', ['git status; git push', 'git status && git push', 'git status || git push', 'git status | git push', 'git status & git push', 'git status\ngit push', 'git status\r\ngit push', 'git push; git status', 'ls;git push', 'cd x && acme api y', '(git push)', 'echo "$(git push)"', 'echo $(git push)', 'git log $(git push)', 'git commit -m "$(git push)"', 'eval x; git push', 'git push "']);
  check('local', ['git status; git commit -m x', 'git add . && git commit -m x', 'git log | git apply']);
  check('unknown', ['git commit -m x; eval y', 'eval y; git commit -m x']);
  check('remote', ['{ git push; }', 'echo `git push`', 'echo "`git push`"', 'echo "a \\"b\\" $(git push)"', 'if true; then git push; fi', 'if git push; then ls; fi', 'for x in 1; do git push; done', 'while ! git push; do ls; done', 'case x in a) git push;; esac', 'f() { git push; }; f', 'function f { git push; }', 'cat <<EOF\n$(git push)\nEOF', "cat <<'EOF'\nit's\nEOF\ngit push", 'cat <<-EOF\n\tx\n\tEOF\ngit push', 'cat <(git push)', 'tee >(git push)', 'echo ${x:-$(git push)}', 'echo x \\\n; git push', 'git \\\npush', 'g\\it push', 'echo \\"; git push; echo \\"', 'git status 2>&1; git push', 'git status &>x; git push', '>x git push', '2>&1 git push', "echo $'it\\'s'; git push", 'a=(git push)'], ['posix']);
  check('remote', ['{ git push }', '1..3 | %{ git push }', '% {git push}', 'if ($x) { git push }', '$x = git push', '$x=git push', '[string]$x = git push', '$a = $b = git push', '$x = (git push)', '@(git push)', '@{ a = $(git push) }', 'function f { git push }', 'try { git push } catch { }', '"`"; git push"; git push', 'g`it push', 'git `\npush', 'echo "a""b"; git push', '@"\n$(git push)\n"@', "@'\nit's\n'@; git push", '<# x #> git push', '\u2018x\u2019; git push', 'git status *>&1; git push', '& { git push }', '. git push'], ['powershell']);
});

test('shell guard: a command that only quotes another is not that command', () => {
  check('local', ['git commit -m "deny gh issue; then git push"', "git commit -m 'then git push'", 'git commit -m "a && git push"'], BOTH, GH);
  check('read', ['grep -rn "gh issue" src', "rg 'git push'", 'gh pr view 1', 'echo "gh api"', 'echo "a; git push"', "printf 'git push\\n' > x"], BOTH, GH);
  check('remote', ['gh pr comment 1 --body "use gh api"', 'gh issue create', 'cd x && gh api repos', 'git commit -m "$(gh issue create)"'], BOTH, GH);
  check('local', ["git commit -F - <<'EOF'\nit's $(git push) and `git push`\nEOF", "git commit -m \"$(cat <<'EOF'\nfix: it's a git push; \"quoted\"\nEOF\n)\"", 'git commit -m "say \\"git push\\""', 'git commit -m "say \\`git push\\`"'], ['posix']);
  check('local', ["git commit -m @'\nit's; git push $(git push)\n'@", 'git commit -m "say `"git push`""', "git commit -m 'it''s; git push'"], ['powershell']);
});

test('shell guard: the program after a wrapper, its options and the variables', () => {
  const wrappers = [
    ...['sudo', 'sudo -u me', 'sudo -nE', 'sudo --user=me', 'sudo --user me --', 'env', 'env X=1', 'env -i A=1', 'env -u X', 'time', 'time -p', 'timeout 5', 'timeout -s KILL 5s', 'timeout --signal=KILL -k 1 5'],
    ...['nice', 'nice -n 5', 'nice -5', 'nohup', 'exec', 'exec -a x', 'command', 'command -p', 'xargs', 'xargs -n1', 'xargs -n 1 -P4', 'xargs -0', 'xargs -I{}', 'npx', 'npx -y', 'npx --package x', 'sudo env X=1 nice', '/usr/bin/env', 'X=1', 'X=1 Y=2', '&'],
  ];
  check('remote', wrappers.flatMap((w) => [`${w} git push`, `${w} acme api x`, `${w} /usr/bin/git.exe push`, `ls | ${w} git push`]));
  check('read', wrappers.flatMap((w) => [`${w} git status`, `${w} acme change view`]));
  check('local', wrappers.map((w) => `${w} git commit -m "git push"`));
  check('unknown', ['sudo --unknown git status', 'env -S "git push"', 'timeout --what 5 git push', 'xargs --what git status']);
  check('read', ['command -v git', 'command -V acme', 'sudo', 'exec > x']);
});

test('shell guard: xargs adds arguments the text does not have', () => {
  check('remote', ['echo push | xargs git', 'echo x | xargs acme', 'echo push | xargs -I{} git {}', 'echo push | xargs -I % git %']);
  check('local', ['echo x | xargs git branch', 'echo x | xargs -I{} git branch {}', 'echo x | xargs git stash']);
  // PowerShell gives what is in parentheses or braces as an argument, and the text does not show it.
  check('local', ['git branch (Get-Date)', 'git config x.y (ls)', 'git tag {x}'], ['powershell']);
  check('remote', ['git (echo push)', 'git -C (pwd) push', 'acme change (echo merge)'], ['powershell']);
  check('unknown', ['echo "git push" | xargs -I{} sh -c "{}"', 'echo x | xargs sh -c', 'echo git | xargs -I % % push']);
});

test('shell guard: the text a shell gets as an argument is read too', () => {
  const shells = ['bash -c', 'sh -c', 'bash -lc', 'bash -eo pipefail -c', 'bash --login -c', '/bin/bash -c', 'bash.exe -c', 'dash -c', 'zsh -c', 'ksh -c', 'cmd /c', 'cmd.exe /d /s /c', 'cmd //c', 'CMD /C', 'powershell -Command', 'powershell -NoProfile -ExecutionPolicy Bypass -Command', 'powershell.exe -c', 'pwsh -c', 'pwsh -nop -com', 'powershell', 'sudo bash -c', 'C:/Windows/System32/cmd.exe /c'];
  check('remote', shells.flatMap((s) => [`${s} "git push"`, `${s} "cd x && git push"`, `${s} "acme api x"`]));
  check('read', shells.flatMap((s) => [`${s} "git status"`, `${s} "ls"`]));
  check('local', shells.map((s) => `${s} "git commit -m x"`));
  check('read', ['bash -c "echo \'git push\'"', "powershell -c \"echo 'git push'\""]);
  check('remote', ['bash -c \'bash -c "git push"\'', "cmd /c 'powershell -c \"git push\"'", 'cmd /c git push', 'cmd /cgit push', "cmd /c 'g^it push'", 'bash -c \'git $1\' _ push', 'powershell -Command git push', 'powershell -Command { git push }']);
  check('unknown', ['bash -c "$x"', "bash -c '$0 push' git", 'bash -c "git status; $x"', 'bash', 'bash -c', 'bash --rcfile x', 'cmd', 'cmd /x y', 'powershell', 'powershell -', 'powershell -what x', "cmd /c '%X% push'", 'bash -c "git status $(ls)"']);
});

test('shell guard: every program of the list shared with the provider is refused in a station', () => {
  const names = [UNIX_RUNNERS, WINDOWS_RUNNERS, POWERSHELL_RUNNERS].flatMap((list) => Object.keys(list));
  const refused = (cmd: string) => BOTH.forEach((d) => assert.ok(['unknown', 'remote'].includes(shellAnswer(cmd, d, ACME)), `${d}: ${cmd}`));
  for (const name of names) for (const program of ['git', 'acme']) refused(`${name} ${program} push`);
  refused(`${FIND_RUNNER.program} . ${FIND_RUNNER.option} git push {} +`);
});

test('shell guard: the commands of the provider\'s deny rules (#125) have the same answer', () => {
  const refused = ['gh issue create --title x', 'gh issue edit 83 --body x', 'gh api repos/o/r/issues', 'gh.exe issue edit 1', '/usr/bin/gh issue comment 1', '~/bin/gh issue list', './gh issue list',
    'C:\\tools\\gh.exe issue edit 1', 'C:/tools/gh.exe issue edit 1', '"C:\\Program Files\\GitHub CLI\\gh.exe" issue edit 1', '& "C:\\Program Files\\GitHub CLI\\gh.exe" issue edit 1',
    'cmd /c gh issue list', 'cmd.exe /c gh issue list', 'bash -c "gh issue edit 83 --body x"', "sh -c 'gh issue edit 83 --body x'", '/bin/bash -c "cd x; gh api y"', 'pwsh -Command "gh issue list"',
    'xargs -n1 gh issue close', 'sudo gh issue list', 'env X=1 gh api x', '& gh issue close 1', 'nohup gh api x', '/usr/bin/env gh api x', '/usr/bin/sudo gh api x',
    'C:\\Windows\\System32\\cmd.exe /c gh api x', 'C:/Windows/System32/cmd.exe /c gh api x', 'dash -c "gh api x"', './scripts/gh issue list', '.\\gh.exe issue list'];
  check('remote', refused, BOTH, GH);
  // These run it too, but the guard does not look for where: a station refuses them for the word.
  check('unknown', ['find . -name x -exec gh issue close {} +', 'iex "gh issue close 1"', 'Invoke-Expression "gh api x"', 'watch -n5 gh issue list', 'setsid gh issue close 1', 'ionice -c3 gh api x', 'flock /tmp/l gh issue close 1', 'wsl gh issue close 1'], BOTH, GH);
  check('local', ['git commit -m "fix(hooks): deny gh issue in a pipe"', 'git commit -m "high issue count"', 'git commit -m "first line\n\ngh issue in the body"'], BOTH, GH);
  check('read', ['gh pr view 118', 'grep -rn "gh issue" src', "rg 'gh api' docs/", 'echo laugh issue'], BOTH, GH);
  check('remote', ['gh pr comment 1 --body "usa gh api"', 'gh pr comment 1 --body-file x.md'], BOTH, GH);
  // In Bash the backticks inside double quotes do run it.
  check('remote', ['git commit -m "docs: `gh api`"'], ['posix'], GH);
  // In PowerShell the last one escapes the quote, and the string has no end.
  check('unknown', ['git commit -m "docs: `gh api`"'], ['powershell'], GH);
  // The text rules let these pass; the guard does not know what the script does with its argument.
  check('unknown', ['./scripts/lint.sh "gh issue"', '..\\tools\\check.ps1 "gh api"'], BOTH, GH);
});

test('shell guard: the word of a program', () => {
  for (const text of ['git', 'a git b', '"git"', "'git push'", ';git;', '/usr/bin/git', 'C:\\x\\git.exe push', '$(git)', 'g=git', 'GIT push', 'a\ngit']) assert.ok(namesProgram(text, 'git'), text);
  for (const text of ['.gitignore', 'git+https://x', 'digit', 'github', 'git-x', 'x.git', '']) assert.ok(!namesProgram(text, 'git'), text);
  assert.ok(!namesProgram('a+b', 'a.b'), 'the name is not a pattern');
});
