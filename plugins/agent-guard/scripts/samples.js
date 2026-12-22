'use strict';

// Calls a rule would stop, made up from the rule itself: at least one for every alternative its
// patterns hold. migrate.js asks the presets about them before it lets a project's rule go, because
// the project's own cases may speak for one half of a rule and not for the other: a rule against
// `AKIA…|INTERNAL-TOKEN-…` with a case for the first looks held by any preset that knows the first.
//
// Not every pattern can be turned round. What cannot is said (`whole: false`), and the rule is then
// kept: nothing here guesses.

const MOST = 400; // strings per pattern; a pattern with more alternatives is not whole

// --- a regular expression read into a tree, the parts these rules use ------------------------------

function parse(source) {
  let i = 0;
  const fail = (why) => {
    throw new Error(why);
  };
  function alternatives() {
    const all = [sequence()];
    while (source[i] === '|') {
      i++;
      all.push(sequence());
    }
    return all.length === 1 ? all[0] : { any: all };
  }
  function sequence() {
    const parts = [];
    while (i < source.length && source[i] !== '|' && source[i] !== ')') parts.push(quantified());
    return { all: parts };
  }
  function quantified() {
    const atom = one();
    const m = /^(?:[*+?]|\{(\d+)(,(\d*))?\})\??/.exec(source.slice(i));
    if (!m) return atom;
    i += m[0].length;
    const min = m[0][0] === '*' || m[0][0] === '?' ? 0 : m[0][0] === '+' ? 1 : Number(m[1]);
    return { atom, min, open: m[0][0] === '*' || m[0][0] === '+' || (m[2] !== undefined && !m[3]) };
  }
  function one() {
    const c = source[i++];
    if (c === '(') {
      let skip = false;
      const head = /^\?(?::|<?[=!]|<\w+>)/.exec(source.slice(i));
      if (head) {
        i += head[0].length;
        skip = /[=!]$/.test(head[0]); // a look around: read past it, and test the result instead
      } else if (source[i] === '?') fail('a group of an unknown kind');
      const inner = alternatives();
      if (source[i++] !== ')') fail('a group left open');
      return skip ? { text: '' } : inner;
    }
    if (c === '[') return set();
    if (c === '.') return { set: 'x' };
    if (c === '^' || c === '$') return { text: '' };
    if (c === '\\') return escape();
    return { text: c };
  }
  function escape() {
    const c = source[i++];
    if (c === 'b' || c === 'B') return { text: '' };
    if (c === 'd') return { set: '7' };
    if (c === 'w') return { set: 'x' };
    if (c === 's') return { set: ' ' };
    if (c === 'S' || c === 'D') return { set: 'x' };
    if (c === 'W') return { set: ' ' };
    if (c === 'n') return { text: '\n' };
    if (c === 'r') return { text: '\r' };
    if (c === 't') return { text: '\t' };
    if (c === 'u') return { text: String.fromCharCode(parseInt(source.slice(i, (i += 4)), 16)) };
    if (c === 'x') return { text: String.fromCharCode(parseInt(source.slice(i, (i += 2)), 16)) };
    if (/[1-9k]/.test(c)) fail('a reference back');
    return { text: c };
  }
  function set() {
    const start = i;
    const not = source[i] === '^';
    if (not) i++;
    const members = [];
    while (source[i] !== ']') {
      if (i >= source.length) fail('a set left open');
      const from = source[i] === '\\' ? (i++, escape()) : { text: source[i++] };
      if (from.text !== undefined && source[i] === '-' && source[i + 1] !== ']') {
        i++;
        if (source[i] === '\\') (i++, escape());
        else i++;
      }
      members.push(from.set || from.text || '');
    }
    i++;
    if (!not) {
      // Single characters written out are alternatives of their own ([fd]); ranges stand for one.
      const plain = !/\\|-/.test(source.slice(start, i - 1));
      return plain ? { any: members.map((text) => ({ text })) } : { set: members[0] };
    }
    const test = new RegExp(`^${source.slice(start - 1, i)}$`);
    return { set: ['x', '7', ' ', '-', '/'].find((ch) => test.test(ch)) || fail('a set that takes nothing plain') };
  }
  const tree = alternatives();
  if (i < source.length) fail('a parenthesis too many');
  return tree;
}

// --- strings that go through every alternative -----------------------------------------------------

// The alternatives of a sequence are covered side by side, not multiplied: every one appears in some
// string, which is what is asked, and the count stays small.
function strings(node) {
  if (node.text !== undefined) return [node.text];
  if (node.set !== undefined) return [node.set];
  if (node.any) return node.any.flatMap(strings);
  if (node.all) {
    const parts = node.all.map(strings);
    const many = Math.max(1, ...parts.map((p) => p.length));
    if (many > MOST) throw new Error('too many alternatives');
    return Array.from({ length: many }, (_, n) => parts.map((p) => p[n % p.length]).join(''));
  }
  const inner = strings(node.atom);
  // "Anything here" is written the way a command has it, with a word and spaces around.
  if (node.atom.set !== undefined && node.open && node.atom.set === 'x' && node.min === 0) return [' x '];
  const often = Math.max(node.min, 1);
  const some = inner.map((s) => s.repeat(often));
  return node.min === 0 && node.atom.set === undefined ? [...some, ''] : some;
}

function patternStrings(source) {
  try {
    const all = [...new Set(strings(parse(source)))];
    return all.length > MOST ? { all: all.slice(0, MOST), whole: false } : { all, whole: true };
  } catch {
    return { all: [], whole: false };
  }
}

// --- calls -----------------------------------------------------------------------------------------

const unescape = (text) => {
  try {
    return JSON.parse(`"${text.replace(/(^|[^\\])"/g, '$1\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`);
  } catch {
    return text;
  }
};

// A longer word that a pattern without an end also reaches: `push --force` with nothing after it stops
// --force-with-lease as well. Only words that exist, so that no rule is kept over a made-up one.
const LONGER = ['--force-with-lease', '--no-verify-signatures', '--all-namespaces', '--volumes-from', '--delete-excluded'];
const longer = (command) => LONGER.flatMap((word) => {
  const at = [...word.matchAll(/-/g)].map((m) => word.slice(0, m.index)).filter((short) => /^--\w/.test(short));
  return at.filter((short) => new RegExp(`${short}(?![\\w-])`).test(command)).map((short) => command.replace(new RegExp(`${short}(?![\\w-])`), word));
});

// { calls, whole }: tool calls that `stops` confirms the rule stops, and whether every string its
// patterns gave could be made into one.
function samplesOf(rule, tools, stops) {
  let whole = true;
  const from = (plain, regex) => {
    if (!plain && !regex) return [undefined];
    if (!regex) return [plain];
    const got = patternStrings(regex);
    if (!got.whole) whole = false;
    return got.all;
  };
  const paths = from(rule.path, rule.pathRegex);
  const commands = from(rule.command, rule.commandRegex);
  const contents = from(rule.content, rule.contentRegex);
  const calls = [];
  const seen = new Set();
  const many = Math.max(paths.length, commands.length, contents.length);
  for (const tool of tools) {
    for (let n = 0; n < many; n++) {
      const [where, command, body] = [paths, commands, contents].map((l) => l[n % l.length]);
      const tries = [];
      if (command !== undefined) for (const c of [command, command.trim(), `x ${command}`, `${command} x`]) tries.push({ command: c });
      else {
        // The pattern may name the JSON around the text ("content":"…); the text is what comes after.
        const texts = body === undefined ? ['x'] : [body, unescape(body), unescape(body.replace(/^[\s\S]*?"(?:new_string|content)":"/, ''))];
        const files = where === undefined ? ['/p/src/a.js'] : [where, `/p/${where}`, `/p${where}`, `/p/${where}/a.js`, `/p${where}/a.js`, `${where}a.js`, `/p${where}a.js`];
        for (const file_path of files) for (const text of texts) tries.push(tool === 'Edit' ? { file_path, old_string: 'y', new_string: text } : { file_path, content: text });
      }
      const input = tries.find((t) => stops({ tool_name: tool, tool_input: t }));
      if (!input) {
        whole = false;
        continue;
      }
      const reached = input.command ? longer(input.command).map((c) => ({ command: c })).filter((t) => stops({ tool_name: tool, tool_input: t })) : [];
      for (const one of [input, ...reached]) {
        const key = tool + JSON.stringify(one);
        if (!seen.has(key)) calls.push({ tool_name: tool, tool_input: one });
        seen.add(key);
      }
    }
  }
  return { calls, whole: whole && calls.length > 0 };
}

module.exports = { patternStrings, samplesOf };
