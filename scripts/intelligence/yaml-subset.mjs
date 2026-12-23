// A reader for the subset of YAML the workflow files use. No npm
// dependencies: workflow-lint runs the tests without `npm ci`.
//
// Read: block mappings and sequences (a sequence may sit at its key's indent),
// `- key: value` items, plain, single-quoted and double-quoted scalars,
// literal (`|`) and folded (`>`) block scalars with `-` or `+` chomping,
// one-line flow sequences of scalars (`[a, 'b']`), comments and blank lines.
// Plain scalars follow the YAML 1.2 core schema: `true`/`false`, `null`/`~`,
// decimal integers and decimals become values; everything else is a string
// (so the key `on` stays a string).
//
// Everything else stops the read with a YamlSubsetError whose `code` names
// the construct and whose `line` is 1-based. It never guesses and never
// drops a construct it cannot read. Codes:
//   UNSUPPORTED_TAB, UNSUPPORTED_DOCUMENT_MARKER, UNSUPPORTED_DIRECTIVE,
//   UNSUPPORTED_ANCHOR, UNSUPPORTED_ALIAS, UNSUPPORTED_TAG,
//   UNSUPPORTED_FLOW_MAPPING, UNSUPPORTED_FLOW_SEQUENCE,
//   UNSUPPORTED_COMPLEX_KEY, UNSUPPORTED_KEY, UNSUPPORTED_ESCAPE,
//   UNSUPPORTED_BLOCK_SCALAR, UNSUPPORTED_NUMBER, UNSUPPORTED_PLAIN_SCALAR,
//   UNSUPPORTED_MULTILINE_SCALAR, UNTERMINATED_QUOTE, DUPLICATE_KEY,
//   BAD_INDENT, EXPECTED_MAPPING, EMPTY_DOCUMENT.

/** A construct outside the subset. `code` names it; `line` is 1-based. */
export class YamlSubsetError extends Error {
  constructor(code, line, message) {
    super(`${code} at line ${line}: ${message}`);
    this.name = 'YamlSubsetError';
    this.code = code;
    this.line = line;
  }
}

const PLAIN_KEY = /^([A-Za-z0-9_][A-Za-z0-9_.-]*)[ ]*:(?=[ ]|$)/;
const QUOTED_KEY = /^(?:'((?:[^']|'')*)'|"([^"\\]*)")[ ]*:(?=[ ]|$)/;
const NUMBER_LIKE = /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$|^0[xo][0-9A-Fa-f]+$|^[-+]?\.(?:inf|Inf|INF)$|^\.(?:nan|NaN|NAN)$/;

const indentOf = (text) => text.length - text.trimStart().length;

/** The typed value of a plain scalar that has already lost its comment. */
function plainValue(text, line) {
  if (text === '' || text === '~' || /^(?:null|Null|NULL)$/.test(text)) return null;
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  if (/^[-+]?[0-9]+$/.test(text) || /^[-+]?[0-9]+\.[0-9]+$/.test(text)) {
    const n = Number(text);
    if (!Number.isSafeInteger(Math.trunc(n))) throw new YamlSubsetError('UNSUPPORTED_NUMBER', line, `${text} is outside the safe integer range`);
    return n;
  }
  if (NUMBER_LIKE.test(text)) throw new YamlSubsetError('UNSUPPORTED_NUMBER', line, `${text} (hexadecimal, octal, exponent, infinity and not-a-number are not read; quote it if it is text)`);
  return text;
}

/** Reads a quoted scalar at the start of `text`. Returns { value, rest }. */
function quoted(text, line) {
  const quote = text[0];
  let value = '';
  for (let i = 1; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") {
      if (ch !== "'") value += ch;
      else if (text[i + 1] === "'") {
        value += "'";
        i++;
      } else return { value, rest: text.slice(i + 1) };
    } else if (ch === '\\') {
      const next = text[++i];
      const map = { '\\': '\\', '"': '"', n: '\n', t: '\t', '/': '/' };
      if (!Object.hasOwn(map, next ?? '')) throw new YamlSubsetError('UNSUPPORTED_ESCAPE', line, `\\${next ?? ''} in a double-quoted scalar`);
      value += map[next];
    } else if (ch === '"') return { value, rest: text.slice(i + 1) };
    else value += ch;
  }
  throw new YamlSubsetError('UNTERMINATED_QUOTE', line, 'a quoted scalar must close on the line it opens (multi-line quoted scalars are not read)');
}

/** Fails unless `rest` is blank or a comment. */
function onlyComment(rest, line, after) {
  if (rest.trim() !== '' && !/^\s+#/.test(rest)) throw new YamlSubsetError('UNSUPPORTED_PLAIN_SCALAR', line, `unexpected text after ${after}: ${JSON.stringify(rest.trim())}`);
}

/** Refuses the indicators this reader does not implement at the start of a value. */
function refuseIndicator(text, line) {
  const table = { '&': ['UNSUPPORTED_ANCHOR', 'an anchor (&name)'], '*': ['UNSUPPORTED_ALIAS', 'an alias (*name)'], '!': ['UNSUPPORTED_TAG', 'a tag (!name)'], '{': ['UNSUPPORTED_FLOW_MAPPING', 'a flow mapping ({...})'] };
  const hit = table[text[0]];
  if (hit) throw new YamlSubsetError(hit[0], line, `${hit[1]} is not read`);
  if (/^[@`%]/.test(text) || /^[?:-](?:\s|$)/.test(text) || /^[,\]}]/.test(text)) throw new YamlSubsetError('UNSUPPORTED_PLAIN_SCALAR', line, `a plain scalar cannot start with ${JSON.stringify(text[0])}`);
}

/** A one-line scalar value: quoted, or plain with its trailing comment removed. */
function scalar(text, line) {
  if (text[0] === "'" || text[0] === '"') {
    const { value, rest } = quoted(text, line);
    onlyComment(rest, line, 'a quoted scalar');
    return value;
  }
  refuseIndicator(text, line);
  const plain = text.replace(/\s+#.*$/, '').trimEnd();
  if (/:\s/.test(plain) || plain.endsWith(':')) throw new YamlSubsetError('UNSUPPORTED_PLAIN_SCALAR', line, 'a plain scalar cannot contain ": " or end with ":" (quote it)');
  return plainValue(plain, line);
}

/** A one-line flow sequence of scalars: `[a, 'b, c', 3]`. */
function flowSequence(text, line) {
  const refuse = (message) => new YamlSubsetError('UNSUPPORTED_FLOW_SEQUENCE', line, message);
  const out = [];
  let rest = text.slice(1).trimStart();
  if (rest.startsWith(']')) {
    onlyComment(rest.slice(1), line, 'a flow sequence');
    return out;
  }
  for (;;) {
    let value;
    if (rest[0] === "'" || rest[0] === '"') {
      ({ value, rest } = quoted(rest, line));
    } else {
      const m = /^[^,\]\[{}#]*/.exec(rest);
      const plain = m[0].trim();
      rest = rest.slice(m[0].length);
      if (plain === '') throw refuse('an empty item, a nested collection or a comment inside a flow sequence is not read');
      refuseIndicator(plain, line);
      if (/:\s/.test(plain) || plain.endsWith(':')) throw refuse('a mapping inside a flow sequence is not read');
      value = plainValue(plain, line);
    }
    out.push(value);
    rest = rest.trimStart();
    if (rest[0] === ',') {
      rest = rest.slice(1).trimStart();
      continue;
    }
    if (rest[0] === ']') {
      onlyComment(rest.slice(1), line, 'a flow sequence');
      return out;
    }
    throw refuse(rest === '' ? 'the sequence must close on the line it opens' : `unexpected ${JSON.stringify(rest[0])}`);
  }
}

/**
 * Parses a document whose root is a block mapping. Returns plain objects
 * (null prototype is not used; keys are checked for duplicates), arrays,
 * strings, numbers, booleans and null.
 */
export function parseYaml(source) {
  const lines = String(source).replace(/^\uFEFF/, '').split(/\r?\n/);
  const isBlank = (i) => lines[i].trim() === '' || lines[i].trimStart().startsWith('#');
  lines.forEach((text, i) => {
    if (/^\s*\t/.test(text) && text.trim() !== '') throw new YamlSubsetError('UNSUPPORTED_TAB', i + 1, 'a tab in indentation');
  });
  let pos = 0;
  const skipBlank = () => {
    while (pos < lines.length && isBlank(pos)) pos++;
  };

  /** A block scalar whose header is on the line before `pos`; `parent` is the indent of its key. */
  function blockScalar(header, parent, headerLine) {
    const m = /^([|>])([-+]?)$/.exec(header.replace(/\s+#.*$/, '').trimEnd());
    if (!m) throw new YamlSubsetError('UNSUPPORTED_BLOCK_SCALAR', headerLine, `header ${JSON.stringify(header)} (an explicit indentation indicator is not read)`);
    const [, style, chomp] = m;
    const body = [];
    let indent = -1;
    while (pos < lines.length) {
      const text = lines[pos];
      if (text.trim() === '') {
        body.push('');
        pos++;
        continue;
      }
      const col = indentOf(text);
      if (indent < 0) {
        if (col <= parent) break;
        indent = col;
      }
      if (col < indent) {
        if (col > parent) throw new YamlSubsetError('BAD_INDENT', pos + 1, 'a block scalar line is indented less than its first line');
        break;
      }
      body.push(text.slice(indent));
      pos++;
    }
    let trailing = 0;
    while (body.length && body[body.length - 1] === '') {
      body.pop();
      trailing++;
    }
    let textOut;
    if (style === '|') textOut = body.join('\n');
    else {
      if (body.some((l) => /^\s/.test(l))) throw new YamlSubsetError('UNSUPPORTED_BLOCK_SCALAR', headerLine, 'a folded scalar with a more-indented line is not read');
      textOut = '';
      for (let i = 0; i < body.length; i++) {
        if (i === 0) textOut = body[0];
        else if (body[i] === '') textOut += '\n';
        else textOut += (body[i - 1] === '' ? '' : ' ') + body[i];
      }
    }
    if (!body.length) return chomp === '+' ? '\n'.repeat(trailing) : '';
    if (chomp === '-') return textOut;
    return `${textOut}\n${chomp === '+' ? '\n'.repeat(trailing) : ''}`;
  }

  /** The value written after `key:` or `- ` on line `at`; `parent` is the indent the value belongs under. */
  function valueAfter(rest, parent, at, { sequenceAtParent }) {
    const text = rest.trim();
    if (text === '' || text.startsWith('#')) {
      skipBlank();
      if (pos >= lines.length) return null;
      const col = indentOf(lines[pos]);
      if (col > parent) return block(col);
      if (sequenceAtParent && col === parent && /^-(?:\s|$)/.test(lines[pos].trimStart())) return sequence(col);
      return null;
    }
    let value;
    if (text[0] === '|' || text[0] === '>') return blockScalar(text, parent, at + 1);
    if (text[0] === '[') value = flowSequence(text, at + 1);
    else value = scalar(text, at + 1);
    skipBlank();
    if (pos < lines.length && indentOf(lines[pos]) > parent) throw new YamlSubsetError('UNSUPPORTED_MULTILINE_SCALAR', pos + 1, 'a scalar continued on a following line is not read (use a block scalar)');
    return value;
  }

  function keyAt(content) {
    const plain = PLAIN_KEY.exec(content);
    if (plain) return { key: plain[1], rest: content.slice(plain[0].length) };
    const q = QUOTED_KEY.exec(content);
    if (q) return { key: q[1] !== undefined ? q[1].replace(/''/g, "'") : q[2], rest: content.slice(q[0].length) };
    return null;
  }

  function mapping(indent) {
    const out = {};
    for (;;) {
      skipBlank();
      if (pos >= lines.length) return out;
      const col = indentOf(lines[pos]);
      if (col < indent) return out;
      if (col > indent) throw new YamlSubsetError('BAD_INDENT', pos + 1, `expected a key at column ${indent + 1}, found deeper indentation`);
      const content = lines[pos].slice(col);
      if (/^-(?:\s|$)/.test(content)) throw new YamlSubsetError('BAD_INDENT', pos + 1, 'a sequence item where a mapping key was expected');
      if (/^\?(?:\s|$)/.test(content)) throw new YamlSubsetError('UNSUPPORTED_COMPLEX_KEY', pos + 1, 'a complex key (? key) is not read');
      const k = keyAt(content);
      if (!k) throw new YamlSubsetError('UNSUPPORTED_KEY', pos + 1, `cannot read a mapping key from ${JSON.stringify(content.trim())}`);
      if (Object.hasOwn(out, k.key)) throw new YamlSubsetError('DUPLICATE_KEY', pos + 1, `key ${JSON.stringify(k.key)} appears twice in one mapping`);
      const at = pos++;
      const value = valueAfter(k.rest, indent, at, { sequenceAtParent: true });
      Object.defineProperty(out, k.key, { value, enumerable: true, writable: true, configurable: true });
    }
  }

  function sequence(indent) {
    const out = [];
    for (;;) {
      skipBlank();
      if (pos >= lines.length) return out;
      const col = indentOf(lines[pos]);
      if (col < indent) return out;
      const content = lines[pos].slice(col);
      if (col > indent) throw new YamlSubsetError('BAD_INDENT', pos + 1, `expected a sequence item at column ${indent + 1}, found deeper indentation`);
      if (!/^-(?:\s|$)/.test(content)) return out;
      const after = content.slice(1);
      const inner = col + 1 + indentOf(after);
      const body = after.trimStart();
      if (body !== '' && !body.startsWith('#') && (keyAt(body) || /^-(?:\s|$)/.test(body) || /^\?(?:\s|$)/.test(body))) {
        // `- key: value` or `- - item`: the item is a block starting on this line.
        lines[pos] = ' '.repeat(inner) + body;
        out.push(block(inner));
      } else {
        const at = pos++;
        out.push(valueAfter(after, indent, at, { sequenceAtParent: false }));
      }
    }
  }

  function block(indent) {
    return /^-(?:\s|$)/.test(lines[pos].slice(indent)) ? sequence(indent) : mapping(indent);
  }

  skipBlank();
  if (pos >= lines.length) throw new YamlSubsetError('EMPTY_DOCUMENT', 1, 'the document has no content');
  lines.forEach((text, i) => {
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(text)) throw new YamlSubsetError('UNSUPPORTED_DOCUMENT_MARKER', i + 1, 'document markers (--- and ...) are not read');
    if (/^%/.test(text)) throw new YamlSubsetError('UNSUPPORTED_DIRECTIVE', i + 1, 'directives are not read');
  });
  const first = indentOf(lines[pos]);
  if (first !== 0) throw new YamlSubsetError('BAD_INDENT', pos + 1, 'the document must start at column 1');
  if (/^-(?:\s|$)/.test(lines[pos])) throw new YamlSubsetError('EXPECTED_MAPPING', pos + 1, 'the document root must be a mapping');
  const root = mapping(0);
  skipBlank();
  if (pos < lines.length) throw new YamlSubsetError('BAD_INDENT', pos + 1, 'content after the end of the root mapping');
  return root;
}
