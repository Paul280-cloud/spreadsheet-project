// engine.js — THE CALCULATION ENGINE (pure logic, NO DOM in this file).
//
// What the UI (app.js) is allowed to call:
//   Engine.setRaw(ref, text)   save what the user typed into a cell
//   Engine.getRaw(ref)         the exact text they typed (for the formula bar)
//   Engine.getDisplay(ref)     what to SHOW in the grid (number, text, or error)
//   Engine.colName(i)          0 -> "A", 9 -> "J"   (also used to draw headers)
//   Engine.colIndex(s)         "A" -> 0, "J" -> 9
//
// How it works, in one breath:
//   A cell holds a number, some text, or a formula like "=A1+B2".
//   To show a formula's result we TOKENIZE the text, PARSE it (respecting
//   * / before + - and parentheses), and as we parse we look up the value of
//   any cell it references. Looking up a referenced cell may mean evaluating
//   ANOTHER formula, and so on — so cells are naturally worked out in the
//   right order. We remember (cache) each result so we never compute a cell
//   twice in one pass, and we keep a set of "cells we are busy computing" so
//   that if a cell ends up needing itself we can shout "circular!" instead of
//   looping forever.

const Engine = (function () {

  // A FormulaError is "thrown" the moment something goes wrong while
  // evaluating, carrying one of the error codes from CONFIG. Whoever started
  // the evaluation catches it and shows that code in the cell.
  class FormulaError {
    constructor(code) { this.code = code; }
  }

  // ----- the engine's memory -----
  const raw = {};            // ref ("B3") -> raw text the user typed ("=A1+5")
  let cache = {};            // ref -> the worked-out result (so we don't redo it)
  let computing = new Set(); // refs we are in the middle of computing right now

  // =====================================================================
  // Column helpers (the UI uses colName to label headers; the parser uses
  // both to turn "C" <-> 2). Written to keep working past Z (AA, AB, ...) so
  // nothing in the project hard-codes the alphabet.
  // =====================================================================
  function colName(index) {
    let name = '';
    index += 1;                       // make it 1-based so the maths is simpler
    while (index > 0) {
      const remainder = (index - 1) % 26;
      name = String.fromCharCode(65 + remainder) + name;
      index = Math.floor((index - 1) / 26);
    }
    return name;
  }

  function colIndex(letters) {
    let n = 0;
    for (const ch of letters.toUpperCase()) {
      n = n * 26 + (ch.charCodeAt(0) - 64);
    }
    return n - 1;                      // back to 0-based ("A" -> 0)
  }

  // =====================================================================
  // Tiny value helpers
  // =====================================================================

  // Is this text a real number? Number('') is 0, so we must reject blanks
  // first — that is the gotcha. Number('Hello') is NaN, so the second half
  // rejects text.
  function isNumber(text) {
    return text.trim() !== '' && !Number.isNaN(Number(text));
  }

  // Turn a JS number into a tidy string. toFixed(10) then Number() rubs out
  // floating-point noise like 0.1 + 0.2 = 0.30000000000000004 -> "0.3".
  function formatNumber(n) {
    return String(Number(n.toFixed(10)));
  }

  // "B3" -> { col: 1, row: 3 }. A bad ref string is a syntax error.
  function parseRef(refString) {
    const match = /^([A-Z]+)(\d+)$/.exec(refString);
    if (!match) throw new FormulaError(CONFIG.ERRORS.SYNTAX);
    return { col: colIndex(match[1]), row: Number(match[2]) };
  }

  // Is a cell actually on our grid? "K1" is off a 10-column (A–J) grid.
  function refInGrid(col, row) {
    return col >= 0 && col < CONFIG.COLUMNS && row >= 1 && row <= CONFIG.ROWS;
  }

  // =====================================================================
  // PUBLIC: store + read raw text
  // =====================================================================
  function setRaw(ref, value) {
    if (value === '' || value == null) delete raw[ref];
    else raw[ref] = value;
    // A single change can affect any formula, so we throw away every cached
    // result. The next getDisplay re-computes lazily. (Simple and correct;
    // see the README for what a faster version would do.)
    cache = {};
  }

  function getRaw(ref) {
    return raw[ref] ?? '';
  }

  // What the grid should SHOW for this cell.
  function getDisplay(ref) {
    const result = resolve(ref);
    if (result === null) return '';                       // empty cell
    if (typeof result === 'object') return result.err;    // an error code
    if (typeof result === 'number') {
      if (!Number.isFinite(result)) return CONFIG.ERRORS.SYNTAX;
      return formatNumber(result);
    }
    return result;                                        // plain text
  }

  // =====================================================================
  // resolve(): work out a cell's result, remembering it and watching for
  // circular references. Returns one of:
  //   null            (empty cell)
  //   a number        (a number cell, or a formula that came out as a number)
  //   a string        (a text cell)
  //   { err: code }   (something went wrong)
  // =====================================================================
  function resolve(ref) {
    if (ref in cache) return cache[ref];                  // already worked out
    if (computing.has(ref)) {                             // we are already
      return { err: CONFIG.ERRORS.CIRCULAR };             // computing this one!
    }

    computing.add(ref);                                   // "busy with this"
    let result;
    try {
      result = computeRaw(ref);
    } catch (e) {
      // Any problem during evaluation lands here as an error result.
      result = { err: e instanceof FormulaError ? e.code : CONFIG.ERRORS.SYNTAX };
    }
    computing.delete(ref);                                // done with it

    cache[ref] = result;
    return result;
  }

  // Decide what a cell IS (number / text / formula / empty) and produce its
  // result. May throw a FormulaError if a formula is broken.
  function computeRaw(ref) {
    const text = raw[ref];
    if (text === undefined || text === '') return null;          // empty
    if (text[0] === '=') return evalFormula(text.slice(1));      // formula
    if (isNumber(text)) return Number(text);                     // number
    return text;                                                 // text
  }

  // When a FORMULA references a cell, it needs that cell as a NUMBER.
  //   empty -> 0      (documented decision: blanks count as zero)
  //   number -> the number
  //   text  -> #VALUE! (this is the "arithmetic on text" rule)
  //   error -> re-throw it, so errors propagate up the chain
  function refAsNumber(ref) {
    const result = resolve(ref);
    if (result === null) return 0;
    if (typeof result === 'number') return result;
    if (typeof result === 'object') throw new FormulaError(result.err);
    throw new FormulaError(CONFIG.ERRORS.VALUE);   // it was text
  }

  // =====================================================================
  // Formula evaluation = tokenize, then parse-and-calculate together.
  // =====================================================================
  function evalFormula(source) {
    const tokens = tokenize(source);
    const parser = makeParser(tokens);
    const value = parser.parseExpression();
    parser.expectEnd();          // anything left over (e.g. "=1 2") is broken
    return value;
  }

  // ----- TOKENIZER: text -> a flat list of tokens -----
  // "A1+10*2" -> [ref A1] [+] [number 10] [*] [number 2]
  function tokenize(source) {
    const tokens = [];
    let i = 0;
    const isDigit  = c => c >= '0' && c <= '9';
    const isLetter = c => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');

    while (i < source.length) {
      const c = source[i];

      if (c === ' ' || c === '\t') { i++; continue; }   // ignore spaces

      // a number: digits and at most a decimal point
      if (isDigit(c) || c === '.') {
        let text = '';
        while (i < source.length && (isDigit(source[i]) || source[i] === '.')) {
          text += source[i++];
        }
        const value = Number(text);
        if (Number.isNaN(value)) throw new FormulaError(CONFIG.ERRORS.SYNTAX);
        tokens.push({ type: 'number', value });
        continue;
      }

      // letters: a cell reference (A1) if digits follow, otherwise a function
      // name (SUM, AVG).
      if (isLetter(c)) {
        let letters = '';
        while (i < source.length && isLetter(source[i])) letters += source[i++];
        let digits = '';
        while (i < source.length && isDigit(source[i])) digits += source[i++];
        if (digits !== '') {
          tokens.push({ type: 'ref', value: letters.toUpperCase() + digits });
        } else {
          tokens.push({ type: 'name', value: letters.toUpperCase() });
        }
        continue;
      }

      // single-character symbols
      if ('+-*/():'.includes(c)) { tokens.push({ type: c }); i++; continue; }

      throw new FormulaError(CONFIG.ERRORS.SYNTAX);      // anything else is junk
    }
    return tokens;
  }

  // ----- PARSER: a recursive-descent parser that also does the maths -----
  // The grammar, read top to bottom, is exactly operator precedence:
  //   expression = term   (('+' | '-') term)*       <- lowest priority
  //   term       = factor (('*' | '/') factor)*     <- binds tighter
  //   factor     = ('+' | '-') factor | primary     <- unary sign, e.g. -A1
  //   primary    = number | ref | name '(' range ')' | '(' expression ')'
  function makeParser(tokens) {
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const SYNTAX = CONFIG.ERRORS.SYNTAX;

    function parseExpression() {
      let value = parseTerm();
      while (peek() && (peek().type === '+' || peek().type === '-')) {
        const op = next().type;
        const right = parseTerm();
        value = op === '+' ? value + right : value - right;
      }
      return value;
    }

    function parseTerm() {
      let value = parseFactor();
      while (peek() && (peek().type === '*' || peek().type === '/')) {
        const op = next().type;
        const right = parseFactor();
        if (op === '*') {
          value = value * right;
        } else {
          if (right === 0) throw new FormulaError(CONFIG.ERRORS.DIV_ZERO);
          value = value / right;
        }
      }
      return value;
    }

    function parseFactor() {
      const t = peek();
      if (!t) throw new FormulaError(SYNTAX);
      if (t.type === '+') { next(); return parseFactor(); }   // +x  ->  x
      if (t.type === '-') { next(); return -parseFactor(); }  // -x  -> -x
      return parsePrimary();
    }

    function parsePrimary() {
      const t = peek();
      if (!t) throw new FormulaError(SYNTAX);

      if (t.type === 'number') { next(); return t.value; }

      if (t.type === 'ref') { next(); return cellRefAsNumber(t.value); }

      if (t.type === '(') {                       // ( expression )
        next();
        const value = parseExpression();
        if (!peek() || peek().type !== ')') throw new FormulaError(SYNTAX);
        next();
        return value;
      }

      if (t.type === 'name') {                    // SUM( range ) / AVG( range )
        next();
        if (!peek() || peek().type !== '(') throw new FormulaError(SYNTAX);
        next();
        const refs = parseRange();
        if (!peek() || peek().type !== ')') throw new FormulaError(SYNTAX);
        next();
        return applyFunction(t.value, refs);
      }

      throw new FormulaError(SYNTAX);
    }

    // a range is "ref : ref", e.g. A1:A5
    function parseRange() {
      const a = peek();
      if (!a || a.type !== 'ref') throw new FormulaError(SYNTAX);
      next();
      if (!peek() || peek().type !== ':') throw new FormulaError(SYNTAX);
      next();
      const b = peek();
      if (!b || b.type !== 'ref') throw new FormulaError(SYNTAX);
      next();
      return rangeRefs(a.value, b.value);
    }

    function expectEnd() {
      if (pos < tokens.length) throw new FormulaError(SYNTAX);
    }

    return { parseExpression, expectEnd };
  }

  // ----- helpers the parser leans on -----

  function cellRefAsNumber(refString) {
    const { col, row } = parseRef(refString);
    if (!refInGrid(col, row)) throw new FormulaError(CONFIG.ERRORS.SYNTAX);
    return refAsNumber(refString);
  }

  // Every ref inside the rectangle from one corner to the other, e.g.
  // "A1","B1","A2","B2" for A1:B2.
  function rangeRefs(aString, bString) {
    const a = parseRef(aString);
    const b = parseRef(bString);
    const c1 = Math.min(a.col, b.col), c2 = Math.max(a.col, b.col);
    const r1 = Math.min(a.row, b.row), r2 = Math.max(a.row, b.row);
    const refs = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        if (!refInGrid(c, r)) throw new FormulaError(CONFIG.ERRORS.SYNTAX);
        refs.push(colName(c) + r);
      }
    }
    return refs;
  }

  function applyFunction(name, refs) {
    const numbers = refs.map(refAsNumber);    // empty->0, text->#VALUE!, error->propagate
    if (name === 'SUM') {
      return numbers.reduce((a, b) => a + b, 0);
    }
    if (name === 'AVG') {
      if (refs.length === 0) throw new FormulaError(CONFIG.ERRORS.SYNTAX);
      return numbers.reduce((a, b) => a + b, 0) / refs.length;
    }
    throw new FormulaError(CONFIG.ERRORS.SYNTAX);   // some function we don't know
  }

  // Only these names escape the engine. Everything above is private.
  return { colName, colIndex, setRaw, getRaw, getDisplay };
})();

