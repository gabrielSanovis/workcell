/**
 * Splits the text of a shell command into the commands a shell would run, for the shell guard
 * (`shell-guard.ts`). It is not a whole parser: where the grammar goes further than this reader, it splits
 * more than the shell would, or says the text is `broken`, so that the guard refuses instead of passing.
 */

/** The shell whose quotes, escapes and expansions the text follows. */
export type ShellDialect = 'posix' | 'powershell' | 'cmd';

export interface Word {
  /** The text after quotes and escapes; an expansion stays as `$name`, a substitution as `$()`. */
  value: string;
  /** The text as written. */
  raw: string;
  /** Part of it is only known when the command runs. */
  live: boolean;
  /** It has a pattern outside quotes that the shell expands (`gi?`, `{git,push}`). */
  pattern: boolean;
}

/** One command: what is between two separators. */
export interface Piece {
  words: Word[];
  /** As written, with the bodies of its heredocs. */
  text: string;
  /** Its input is written in the text itself: a heredoc or a here-string. */
  inlineInput: boolean;
  /** PowerShell: it comes after the call operator `&`. */
  called: boolean;
  /** PowerShell: a `(...)` or `{...}` follows, and what it gives is one more argument. */
  open: boolean;
  /** PowerShell: the variable that receives its result (`$env:X = ...`). */
  assigned: string[];
}

export interface Reading {
  /** In no particular order: also the ones inside `$(...)`, backticks, `( )` and `{ }`. */
  pieces: Piece[];
  /** The reader lost track: unbalanced quotes, a heredoc without its end. */
  broken: boolean;
}

interface Heredoc {
  end: string;
  /** With the end in quotes the shell expands nothing in the body. */
  literal: boolean;
  tabs: boolean;
  piece: Piece;
}

const MAX_DEPTH = 40;
const ESCAPE: Record<ShellDialect, string> = { posix: '\\', powershell: '`', cmd: '^' };
const SEPARATORS: Record<ShellDialect, string> = { posix: ';&|\n()', powershell: ';&|\n(){}', cmd: '&|\n()' };
const VARIABLE: Record<ShellDialect, RegExp> = { posix: /\$(?:\w+|[@*#?$!-])/y, powershell: /\$(?:[\w:]+|[?$^])/y, cmd: /%[^%\s]*%?|![^!\s]+!/y };
const REDIRECT = /<<<|<<-?|&>>?|<>|<&|>&|>>|>\||[<>]/y;
/** `$x = `, `$env:X = `, `${x} += `, `[int]$x = `: in PowerShell, what comes after it still runs. */
const PS_ASSIGNMENT = /(?:\[[\w.[\]]+\]\s*)?\$(?:\{([^}]*)\}|([\w:]+))(?:\.\w+|\[[^\]\n]*\])*[ \t]*(?:[-+*/%]|\?\?)?=(?!=)[ \t]*/y;

const isBlank = (c: string): boolean => c === ' ' || c === '\t';
const newWord = (): Word => ({ value: '', raw: '', live: false, pattern: false });
const newPiece = (called = false): Piece => ({ words: [], text: '', inlineInput: false, called, open: false, assigned: [] });

class Reader {
  private pos = 0;
  private piece = newPiece();
  private start = 0;
  private sawCase = false;
  private readonly heredocs: Heredoc[] = [];

  constructor(
    private readonly text: string,
    private readonly dialect: ShellDialect,
    private readonly out: Reading,
    private readonly depth: number,
  ) {}

  /** Reads commands up to `close`, or to the end of the text without one. */
  commands(close = ''): void {
    if (this.depth > MAX_DEPTH) return this.giveUp();
    this.begin();
    while (this.pos < this.text.length && this.text[this.pos] !== close) this.step(this.text[this.pos]!);
    this.flush();
    const closed = !close || this.pos < this.text.length;
    // The `)` of a `case` pattern looks the same as the end of `$(`.
    if (!closed || this.heredocs.length || (close && this.sawCase)) this.out.broken = true;
    this.pos++;
  }

  /** Reads a text the shell only expands: a string in double quotes, `${...}`, the body of a heredoc. */
  expansions(stop = ''): Word {
    const word = newWord();
    while (this.pos < this.text.length) {
      const c = this.text[this.pos]!;
      if (c === stop) {
        this.pos++;
        return word;
      }
      if (c === ESCAPE[this.dialect] && this.dialect !== 'cmd') this.escapeInQuotes(word);
      else if (!this.expansion(word)) word.value += this.text[this.pos++]!;
    }
    if (stop) this.out.broken = true;
    return word;
  }

  private giveUp(): void {
    this.out.broken = true;
    this.pos = this.text.length;
  }

  private begin(called = false): void {
    this.piece = newPiece(called);
    this.start = this.pos;
  }

  private flush(): void {
    this.piece.text = this.text.slice(this.start, this.pos) + this.piece.text;
    if (this.piece.words.length || this.piece.assigned.length) this.out.pieces.push(this.piece);
  }

  private step(c: string): void {
    if (isBlank(c)) this.pos++;
    else if (this.comment(c) || this.redirect() || this.assignment(c)) return;
    else if (SEPARATORS[this.dialect].includes(c)) this.separator(c);
    else {
      const word = this.word();
      this.sawCase ||= word.raw === 'case';
      this.piece.words.push(word);
    }
  }

  private comment(c: string): boolean {
    if (this.dialect === 'cmd') return false;
    if (this.dialect === 'powershell' && this.text.startsWith('<#', this.pos)) {
      const end = this.text.indexOf('#>', this.pos);
      if (end < 0) this.giveUp();
      else this.pos = end + 2;
      return true;
    }
    if (c !== '#') return false;
    this.flush();
    const end = this.text.indexOf('\n', this.pos);
    this.pos = end < 0 ? this.text.length : end;
    this.begin();
    return true;
  }

  private separator(c: string): void {
    this.piece.open = this.dialect === 'powershell' && (c === '(' || c === '{');
    this.flush();
    this.pos++;
    if (c === '\n') this.readHeredocs();
    // Commands in parentheses are read apart, so that their `)` is not taken as the end of a `$(`.
    if (c === '(') this.nested();
    const called = this.dialect === 'powershell' && c === '&' && this.text[this.pos] !== '&' && this.text[this.pos - 2] !== '&';
    // `& (...)` and `& $(...)` run a program with a computed name.
    if (called && /^[ \t]*\$?\(/.test(this.text.slice(this.pos, this.pos + 80))) this.out.broken = true;
    this.begin(called);
  }

  /** Reads the commands up to the next `)` one level down, and goes on after it. */
  private nested(): void {
    const inner = new Reader(this.text, this.dialect, this.out, this.depth + 1);
    inner.pos = this.pos;
    inner.commands(')');
    this.pos = inner.pos;
  }

  private assignment(c: string): boolean {
    if (this.dialect !== 'powershell' || this.piece.words.length || (c !== '$' && c !== '[')) return false;
    PS_ASSIGNMENT.lastIndex = this.pos;
    const match = PS_ASSIGNMENT.exec(this.text);
    if (!match) return false;
    this.piece.assigned.push(match[1] ?? match[2]!);
    this.pos += match[0].length;
    return true;
  }

  private redirect(): boolean {
    // `<(` is an argument, not a redirection.
    if (!this.wordEnds()) return false;
    REDIRECT.lastIndex = this.pos;
    const operator = REDIRECT.exec(this.text)?.[0];
    if (!operator) return false;
    // `2>`, `*>`: the number is of the redirection, not an argument.
    const before = this.piece.words.at(-1);
    if (before && !isBlank(this.text[this.pos - 1]!) && /^(?:\d+|\*)$/.test(before.raw)) this.piece.words.pop();
    this.pos += operator.length;
    while (isBlank(this.text[this.pos] ?? '')) this.pos++;
    const target = this.word();
    this.inlineInput(operator, target.raw);
    return true;
  }

  private inlineInput(operator: string, end: string): void {
    if (!operator.startsWith('<<')) return;
    this.piece.inlineInput = true;
    if (operator === '<<<') return;
    this.heredocs.push({ end: end.replace(/["'\\]/g, ''), literal: /["'\\]/.test(end), tabs: operator === '<<-', piece: this.piece });
  }

  private readHeredocs(): void {
    for (const { end, literal, tabs, piece } of this.heredocs.splice(0)) {
      const lines: string[] = [];
      for (;;) {
        if (this.pos >= this.text.length) return this.giveUp();
        const next = this.text.indexOf('\n', this.pos);
        const line = this.text.slice(this.pos, next < 0 ? undefined : next);
        this.pos = next < 0 ? this.text.length : next + 1;
        if ((tabs ? line.replace(/^\t+/, '') : line) === end) break;
        lines.push(line);
      }
      const body = lines.join('\n');
      piece.text += `\n${body}`;
      if (!literal) new Reader(body, this.dialect, this.out, this.depth + 1).expansions();
    }
  }

  private word(): Word {
    const word = newWord();
    const start = this.pos;
    while (this.pos < this.text.length && !this.wordEnds()) this.wordPart(word);
    word.raw = this.text.slice(start, this.pos);
    // PowerShell stops reading quotes after `--%`: with one in the line, this reader would lose count.
    if (this.dialect === 'powershell' && word.raw === '--%' && /^[^\n]*["']/.test(this.text.slice(this.pos))) this.out.broken = true;
    return word;
  }

  private wordEnds(): boolean {
    const c = this.text[this.pos]!;
    if (c === '<' || c === '>') return this.dialect !== 'posix' || this.text[this.pos + 1] !== '(';
    return isBlank(c) || SEPARATORS[this.dialect].includes(c);
  }

  private wordPart(word: Word): void {
    const c = this.text[this.pos]!;
    if (c === ESCAPE[this.dialect]) {
      const next = this.text[this.pos + 1] ?? '';
      if (next !== '\n') word.value += next;
      this.pos += 2;
    } else if (c === '<' || c === '>') {
      // Only `<(...)` and `>(...)` get here: a command whose file name becomes the argument.
      this.pos += 2;
      this.nested();
      word.value += '$()';
      word.live = true;
    } else if (!this.quoted(c, word) && !this.expansion(word)) {
      if (this.dialect === 'posix' && '*?[{'.includes(c)) word.pattern = true;
      word.value += c;
      this.pos++;
    }
  }

  private quoted(c: string, word: Word): boolean {
    if (this.dialect === 'powershell' && c === '@') return this.hereString(word);
    if (this.dialect === 'posix' && this.text.startsWith("$'", this.pos)) return this.ansiString(word);
    // `$"..."` is a plain string, for translation.
    const open = this.dialect === 'posix' && this.text.startsWith('$"', this.pos) ? 2 : Number(c === '"');
    if (open) {
      this.pos += open;
      this.append(word, this.expansions('"'));
      return true;
    }
    return c === "'" && this.dialect !== 'cmd' && this.literal(word);
  }

  private literal(word: Word): boolean {
    const end = this.text.indexOf("'", this.pos + 1);
    if (end < 0) this.giveUp();
    else {
      word.value += this.text.slice(this.pos + 1, end);
      this.pos = end + 1;
    }
    return true;
  }

  /** `$'...'` has escapes of its own (`\x67`), which this reader does not decode. */
  private ansiString(word: Word): boolean {
    const match = /^\$'((?:[^'\\]|\\[^])*)'/.exec(this.text.slice(this.pos));
    if (!match) this.giveUp();
    else {
      word.value += match[1]!;
      if (match[1]!.includes('\\')) {
        word.value += '$';
        word.live = true;
      }
      this.pos += match[0].length;
    }
    return true;
  }

  /** PowerShell's `@'...'@` and `@"..."@`, whose quotes only end at the start of a line. */
  private hereString(word: Word): boolean {
    const open = /^@(["'])[ \t]*\n/.exec(this.text.slice(this.pos, this.pos + 200));
    if (!open) return false;
    const from = this.pos + open[0].length;
    const end = this.text.indexOf(`\n${open[1]!}@`, from - 1);
    if (end < 0) this.giveUp();
    else {
      const body = this.text.slice(from, end);
      if (open[1] === "'") word.value += body;
      else this.append(word, new Reader(body, this.dialect, this.out, this.depth + 1).expansions());
      this.pos = end + 3;
    }
    return true;
  }

  private append(word: Word, part: Word): void {
    word.value += part.value;
    word.live ||= part.live;
  }

  private escapeInQuotes(word: Word): void {
    const next = this.text[this.pos + 1] ?? '';
    const escapes = this.dialect === 'powershell' || '$`"\\\n'.includes(next);
    if (!escapes) word.value += '\\';
    if (next !== '\n') word.value += next;
    this.pos += 2;
  }

  /** What the shell replaces when it runs the command; the commands inside are read too. */
  private expansion(word: Word): boolean {
    const c = this.text[this.pos]!;
    if (this.dialect === 'posix' && c === '`') this.backticks();
    else if (this.dialect !== 'cmd' && this.text.startsWith('$(', this.pos)) {
      this.pos += 2;
      this.nested();
    } else if (this.dialect !== 'cmd' && this.text.startsWith('${', this.pos)) {
      this.pos += 2;
      this.expansions('}');
    } else {
      VARIABLE[this.dialect].lastIndex = this.pos;
      const name = VARIABLE[this.dialect].exec(this.text)?.[0];
      if (!name) return false;
      this.pos += name.length;
      word.value += this.dialect === 'cmd' ? '$' : name;
      word.live = true;
      return true;
    }
    word.value += '$()';
    word.live = true;
    return true;
  }

  private backticks(): void {
    const match = /^`((?:[^`\\]|\\[^])*)`/.exec(this.text.slice(this.pos));
    if (!match) return this.giveUp();
    new Reader(match[1]!.replace(/\\([`\\$])/g, '$1'), this.dialect, this.out, this.depth + 1).commands();
    this.pos += match[0].length;
  }
}

/** PowerShell reads typographic quotes as plain ones. */
const plainQuotes = (text: string): string => text.replace(/[\u2018-\u201b]/g, "'").replace(/[\u201c-\u201e]/g, '"');

export function readShell(text: string, dialect: ShellDialect, depth = 0): Reading {
  const out: Reading = { pieces: [], broken: false };
  const lines = text.replace(/\r\n?/g, '\n');
  new Reader(dialect === 'powershell' ? plainQuotes(lines) : lines, dialect, out, depth).commands();
  return out;
}
