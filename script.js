/* =====================================================================
   MINISHEET — a small but real spreadsheet engine
   =====================================================================

   This file is organized into five layers, in the order data flows
   through the app:

     1. CONFIG & ADDRESSING   - grid dimensions, A1 <-> (row,col) helpers
     2. MODEL                  - the source of truth: raw cell contents,
                                  computed values, and the dependency graph
     3. FORMULA ENGINE         - tokenizer -> parser -> evaluator for
                                  formulas like =A1+B2*SUM(C1:C5)
     4. RECALCULATION          - figuring out, after an edit, which cells
                                  are affected and in what order to
                                  recompute them (with cycle detection)
     5. UI / VIEW              - building the grid, the formula bar,
                                  selection, keyboard navigation, etc.

   FEATURE: LOCALSTORAGE PERSISTENCE
   - Auto-saves after every edit
   - Loads saved data on page refresh
   - Includes a "Clear All" button to start fresh

   Nothing outside the MODEL layer is allowed to know about formulas
   directly, and nothing outside the UI layer touches the DOM. That
   separation is what keeps this manageable.
   ===================================================================== */

(() => {
  "use strict";

  /* ===================================================================
     1. CONFIG & ADDRESSING
     =================================================================== */

  const NUM_COLS = 10;  // A..J
  const NUM_ROWS = 20;  // 1..20

  // "A1" -> { row: 0, col: 0 }   (row/col are 0-indexed internally)
  function parseAddress(addr) {
    const match = /^([A-Za-z]+)(\d+)$/.exec(addr.trim());
    if (!match) return null;
    const [, colLetters, rowDigits] = match;
    const col = colLettersToIndex(colLetters.toUpperCase());
    const row = parseInt(rowDigits, 10) - 1;
    if (col < 0 || col >= NUM_COLS || row < 0 || row >= NUM_ROWS) return null;
    return { row, col };
  }

  // "A" -> 0, "B" -> 1, ... (supports multi-letter in case the grid grows)
  function colLettersToIndex(letters) {
    let n = 0;
    for (const ch of letters) {
      n = n * 26 + (ch.charCodeAt(0) - 64);
    }
    return n - 1;
  }

  function colIndexToLetters(index) {
    let n = index + 1;
    let s = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function addressKey(row, col) {
    return colIndexToLetters(col) + (row + 1);
  }

  /* ===================================================================
     2. MODEL
     ===================================================================

     Two parallel maps, both keyed by address string ("A1"):

       rawContents.get("A1")  -> "=B1+B2"   (exactly what the user typed)
       computed.get("A1")     -> { value: 7, error: null }

     Plus a dependency graph:

       dependsOn.get("A1")   -> Set of cells that A1's formula reads from
       dependents.get("B1")  -> Set of cells that read from B1

     dependents is the reverse index — it's what lets us answer
     "if B1 changes, who needs to recompute?" in O(1) instead of
     scanning the whole sheet every time.
     =================================================================== */

  const rawContents = new Map();   // addr -> string the user typed
  const computed     = new Map();  // addr -> { value, error }
  const dependsOn     = new Map(); // addr -> Set<addr> this cell reads
  const dependents    = new Map(); // addr -> Set<addr> that read this cell

  function getRaw(addr) {
    return rawContents.get(addr) || "";
  }

  function getComputed(addr) {
    return computed.get(addr) || { value: "", error: null };
  }

  function getDependents(addr) {
    return dependents.get(addr) || new Set();
  }

  // Rewire the dependency graph for `addr` to point at `newDeps`.
  // Always called before re-evaluating a formula so stale edges
  // (e.g. from a formula that used to reference C3 but no longer does)
  // get cleaned up.
  function setDependsOn(addr, newDeps) {
    const oldDeps = dependsOn.get(addr);
    if (oldDeps) {
      for (const dep of oldDeps) {
        const back = dependents.get(dep);
        if (back) {
          back.delete(addr);
          if (back.size === 0) dependents.delete(dep);
        }
      }
    }
    dependsOn.set(addr, newDeps);
    for (const dep of newDeps) {
      if (!dependents.has(dep)) dependents.set(dep, new Set());
      dependents.get(dep).add(addr);
    }
  }

  function clearDependsOn(addr) {
    setDependsOn(addr, new Set());
    dependsOn.delete(addr);
  }

  /* ===================================================================
     LOCALSTORAGE PERSISTENCE LAYER
     ===================================================================
     
     I'm adding localStorage to save the spreadsheet automatically.
     This way, if the user refreshes the page, their data is still there.
     I store rawContents as JSON so I can rebuild the entire sheet on load.
     =================================================================== */

  const STORAGE_KEY = "minisheet_data";

  // Save all cell contents to localStorage
  // I call this after every edit so no work is lost
  function saveToStorage() {
    try {
      // I convert the Map to a plain object so JSON.stringify works
      const dataToSave = {};
      for (const [addr, content] of rawContents) {
        dataToSave[addr] = content;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(dataToSave));
    } catch (e) {
      // Storage might be full or disabled, but we don't crash — just log it
      console.warn("Could not save to localStorage:", e);
    }
  }

  // Load saved data from localStorage on startup
  // I rebuild the rawContents map from the stored JSON
  function loadFromStorage() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return false; // Nothing saved yet
      
      const data = JSON.parse(saved);
      // I populate rawContents with the saved data
      for (const [addr, content] of Object.entries(data)) {
        rawContents.set(addr, content);
      }
      return true; // Successfully loaded
    } catch (e) {
      console.warn("Could not load from localStorage:", e);
      return false;
    }
  }

  // Clear all data from storage and spreadsheet
  // I call this when the user clicks the "Clear All" button
  function clearAllData() {
    rawContents.clear();
    computed.clear();
    dependsOn.clear();
    dependents.clear();
    localStorage.removeItem(STORAGE_KEY);
  }

  /* ===================================================================
     3. FORMULA ENGINE
     ===================================================================

     A formula like:

         =SUM(A1:A3) + B2 * -2

     goes through three stages:

       tokenize()  "=SUM(A1:A3) + B2 * -2"
                    -> [SUM, (, A1:A3, ), +, B2, *, -, 2]

       parse()      tokens -> an expression tree (recursive descent,
                    so * and / bind tighter than + and -, and
                    parentheses/function calls nest naturally)

       evaluate()   tree -> a number (or throws a FormulaError, which
                    the cell then displays as e.g. #REF! or #DIV/0!)

     This is a textbook recursive-descent parser — the same technique
     used for parsing real programming language expressions, just with
     a tiny grammar.
     =================================================================== */

  class FormulaError extends Error {
    constructor(code) {
      super(code);
      this.code = code; // "#REF!", "#DIV/0!", "#NAME?", "#ERROR!", "#CIRCULAR!"
    }
  }

  const FUNCTIONS = {
    SUM:     (nums) => nums.reduce((a, b) => a + b, 0),
    AVERAGE: (nums) => nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0,
    MIN:     (nums) => nums.length ? Math.min(...nums) : 0,
    MAX:     (nums) => nums.length ? Math.max(...nums) : 0,
    COUNT:   (nums) => nums.length,
  };

  // ---- Tokenizer ------------------------------------------------------
  // Turns the formula text (without the leading "=") into a flat list
  // of tokens: numbers, cell refs, ranges, identifiers, operators, etc.
  function tokenize(src) {
    const tokens = [];
    let i = 0;
    const isDigit = (c) => c >= "0" && c <= "9";
    const isAlpha = (c) => /[A-Za-z]/.test(c);

    while (i < src.length) {
      const c = src[i];

      if (c === " " || c === "\t") { i++; continue; }

      if ("+-*/(),".includes(c)) {
        tokens.push({ type: c, value: c });
        i++;
        continue;
      }

      if (isDigit(c) || (c === "." && isDigit(src[i + 1]))) {
        let j = i;
        while (j < src.length && (isDigit(src[j]) || src[j] === ".")) j++;
        tokens.push({ type: "NUMBER", value: parseFloat(src.slice(i, j)) });
        i = j;
        continue;
      }

      if (isAlpha(c)) {
        let j = i;
        while (j < src.length && /[A-Za-z0-9]/.test(src[j])) j++;
        let word = src.slice(i, j);
        i = j;

        // Range like A1:A5 — greedily check for ":" + another ref
        if (src[i] === ":" ) {
          let k = i + 1;
          while (k < src.length && /[A-Za-z0-9]/.test(src[k])) k++;
          const second = src.slice(i + 1, k);
          if (/^[A-Za-z]+\d+$/.test(word) && /^[A-Za-z]+\d+$/.test(second)) {
            tokens.push({ type: "RANGE", value: [word.toUpperCase(), second.toUpperCase()] });
            i = k;
            continue;
          }
        }

        if (/^[A-Za-z]+\d+$/.test(word)) {
          tokens.push({ type: "REF", value: word.toUpperCase() });
        } else {
          tokens.push({ type: "IDENT", value: word.toUpperCase() });
        }
        continue;
      }

      throw new FormulaError("#ERROR!");
    }

    tokens.push({ type: "EOF" });
    return tokens;
  }

  // ---- Parser -----------------------------------------------------------
  // Grammar (lowest to highest precedence):
  //   expr   := term (("+" | "-") term)*
  //   term   := unary (("*" | "/") unary)*
  //   unary  := "-" unary | primary
  //   primary:= NUMBER | REF | RANGE | IDENT "(" args ")" | "(" expr ")"
  function parse(tokens) {
    let pos = 0;
    const peek = () => tokens[pos];
    const advance = () => tokens[pos++];
    const expect = (type) => {
      if (peek().type !== type) throw new FormulaError("#ERROR!");
      return advance();
    };

    function parseExpr() {
      let node = parseTerm();
      while (peek().type === "+" || peek().type === "-") {
        const op = advance().type;
        node = { kind: "binary", op, left: node, right: parseTerm() };
      }
      return node;
    }

    function parseTerm() {
      let node = parseUnary();
      while (peek().type === "*" || peek().type === "/") {
        const op = advance().type;
        node = { kind: "binary", op, left: node, right: parseUnary() };
      }
      return node;
    }

    function parseUnary() {
      if (peek().type === "-") {
        advance();
        return { kind: "negate", value: parseUnary() };
      }
      if (peek().type === "+") { // unary plus is a no-op
        advance();
        return parseUnary();
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = peek();

      if (tok.type === "NUMBER") { advance(); return { kind: "number", value: tok.value }; }
      if (tok.type === "REF")    { advance(); return { kind: "ref", addr: tok.value }; }
      if (tok.type === "RANGE")  { advance(); return { kind: "range", from: tok.value[0], to: tok.value[1] }; }

      if (tok.type === "(") {
        advance();
        const node = parseExpr();
        expect(")");
        return node;
      }

      if (tok.type === "IDENT") {
        advance();
        const name = tok.value;
        expect("(");
        const args = [];
        if (peek().type !== ")") {
          args.push(parseExpr());
          while (peek().type === ",") { advance(); args.push(parseExpr()); }
        }
        expect(")");
        if (!(name in FUNCTIONS)) throw new FormulaError("#NAME?");
        return { kind: "call", name, args };
      }

      throw new FormulaError("#ERROR!");
    }

    const tree = parseExpr();
    if (peek().type !== "EOF") throw new FormulaError("#ERROR!");
    return tree;
  }

  // ---- Evaluator -------------------------------------------------------
  // Walks the parse tree. `addr` is the address of the cell that owns
  // this formula (needed to detect direct self-reference and to know
  // whose dependency set we're building). `visiting` is the set of
  // cells currently on the call stack, used to catch circular refs
  // *during* evaluation (belt-and-suspenders alongside the graph-level
  // cycle check in the recalculation layer).
  function evaluateNode(node, ctx) {
    switch (node.kind) {
      case "number": return node.value;

      case "negate": return -evaluateNode(node.value, ctx);

      case "binary": {
        const l = evaluateNode(node.left, ctx);
        const r = evaluateNode(node.right, ctx);
        switch (node.op) {
          case "+": return l + r;
          case "-": return l - r;
          case "*": return l * r;
          case "/":
            if (r === 0) throw new FormulaError("#DIV/0!");
            return l / r;
        }
        break;
      }

      case "ref": {
        const target = node.addr;
        ctx.deps.add(target);
        if (target === ctx.self) throw new FormulaError("#CIRCULAR!");
        if (ctx.visiting.has(target)) throw new FormulaError("#CIRCULAR!");
        return readCellAsNumber(target, ctx);
      }

      case "range": {
        return collectRange(node.from, node.to, ctx)
          .reduce((a, b) => a + 0 * b, 0); // ranges alone aren't numbers; only valid inside functions
      }

      case "call": {
        // Function args may be ranges (SUM(A1:A5)) or scalars (SUM(A1, 2))
        const nums = [];
        for (const arg of node.args) {
          if (arg.kind === "range") {
            nums.push(...collectRange(arg.from, arg.to, ctx));
          } else {
            nums.push(evaluateNode(arg, ctx));
          }
        }
        return FUNCTIONS[node.name](nums);
      }
    }
  }

  function collectRange(fromAddr, toAddr, ctx) {
    const from = parseAddress(fromAddr);
    const to = parseAddress(toAddr);
    if (!from || !to) throw new FormulaError("#REF!");
    const r0 = Math.min(from.row, to.row), r1 = Math.max(from.row, to.row);
    const c0 = Math.min(from.col, to.col), c1 = Math.max(from.col, to.col);
    const values = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = addressKey(r, c);
        ctx.deps.add(key);
        if (key === ctx.self || ctx.visiting.has(key)) throw new FormulaError("#CIRCULAR!");
        const v = readCellAsNumber(key, ctx, true);
        if (v !== null) values.push(v);
      }
    }
    return values;
  }

  // Reads another cell's *already computed* value as a number for use
  // inside a formula. `lenient` (used by ranges) treats blank/text
  // cells as "skip" rather than an error, matching how SUM(A1:A5)
  // behaves in real spreadsheets when some cells in the range are blank.
  function readCellAsNumber(addr, ctx, lenient = false) {
    if (!parseAddress(addr)) throw new FormulaError("#REF!");
    const raw = getRaw(addr);
    if (raw.trim() === "") return lenient ? null : 0;

    const cell = getComputed(addr);
    if (cell.error) throw new FormulaError("#REF!");

    const num = Number(cell.value);
    if (Number.isNaN(num)) {
      if (lenient) return null; // text cell inside a range: ignored
      throw new FormulaError("#VALUE!");
    }
    return num;
  }

  // Parses + evaluates a formula string (without leading "="), returning
  // { value, deps, error }. Never throws — formula errors are captured
  // and returned so the caller can store them on the cell.
  function runFormula(addr, formulaSrc) {
    const deps = new Set();
    try {
      const tokens = tokenize(formulaSrc);
      const tree = parse(tokens);
      const ctx = { self: addr, deps, visiting: new Set([addr]) };
      const value = evaluateNode(tree, ctx);
      if (typeof value !== "number" || Number.isNaN(value)) {
        return { value: null, deps, error: "#VALUE!" };
      }
      return { value, deps, error: null };
    } catch (e) {
      if (e instanceof FormulaError) return { value: null, deps, error: e.code };
      return { value: null, deps, error: "#ERROR!" };
    }
  }

  /* ===================================================================
     4. RECALCULATION
     ===================================================================

     When a cell's raw content changes, we need to:

       1. Re-run its formula (if any) and update the dependency graph.
       2. Find every cell that is *transitively* affected (its direct
          dependents, their dependents, and so on).
       3. Recompute those cells in dependency order — a cell can't be
          recomputed correctly until everything it depends on already
          has its new value.
       4. Detect cycles (A1 depends on B1 which depends on A1) so we
          fail loudly with #CIRCULAR! instead of looping forever.

     This is done with a topological sort (Kahn's algorithm) over the
     subgraph of affected cells, which is the standard approach real
     spreadsheets use and keeps recalculation to O(affected cells)
     rather than O(whole sheet) on every keystroke.
     =================================================================== */

  function recomputeCell(addr) {
    const raw = getRaw(addr);

    if (raw.trim() === "") {
      clearDependsOn(addr);
      computed.set(addr, { value: "", error: null });
      return;
    }

    if (raw.startsWith("=")) {
      const { value, deps, error } = runFormula(addr, raw.slice(1));
      setDependsOn(addr, deps);
      computed.set(addr, { value: error ? "" : value, error });
      return;
    }

    // Plain value: number if it parses cleanly as one, else literal text.
    clearDependsOn(addr);
    const trimmed = raw.trim();
    const asNum = Number(trimmed);
    if (trimmed !== "" && !Number.isNaN(asNum)) {
      computed.set(addr, { value: asNum, error: null });
    } else {
      computed.set(addr, { value: raw, error: null });
    }
  }

  // Collects `start` plus every cell reachable by following `dependents`
  // edges (i.e. everything downstream that could be affected).
  function collectAffected(start) {
    const affected = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const cur = queue.shift();
      for (const dep of getDependents(cur)) {
        if (!affected.has(dep)) {
          affected.add(dep);
          queue.push(dep);
        }
      }
    }
    return affected;
  }

  // Topologically sorts `affected` using Kahn's algorithm restricted to
  // edges *within* that set. Returns { order, cyclic } — cells on a
  // cycle are reported separately so we can mark them #CIRCULAR! instead
  // of silently dropping them.
  function topoSortAffected(affected) {
    const inDegree = new Map();
    for (const addr of affected) inDegree.set(addr, 0);

    for (const addr of affected) {
      const deps = dependsOn.get(addr);
      if (!deps) continue;
      for (const dep of deps) {
        if (affected.has(dep)) {
          inDegree.set(addr, inDegree.get(addr) + 1);
        }
      }
    }

    const queue = [...affected].filter((a) => inDegree.get(a) === 0);
    const order = [];
    while (queue.length) {
      const cur = queue.shift();
      order.push(cur);
      for (const dependent of getDependents(cur)) {
        if (!affected.has(dependent)) continue;
        inDegree.set(dependent, inDegree.get(dependent) - 1);
        if (inDegree.get(dependent) === 0) queue.push(dependent);
      }
    }

    const cyclic = [...affected].filter((a) => !order.includes(a));
    return { order, cyclic };
  }

  // Public entry point: call this after writing a new raw value into
  // `addr`. Recomputes addr itself, then every downstream cell, in the
  // correct order, and returns the full set of addresses that changed
  // visually (so the UI knows what to redraw).
  function setCellContents(addr, newRaw) {
    rawContents.set(addr, newRaw);

    // Re-parse `addr`'s formula (if any) right away. This is essential
    // *before* we look at the dependency graph below: until this line
    // runs, dependsOn/dependents still reflect addr's *previous*
    // formula, so a brand-new edge (e.g. addr now references a cell it
    // didn't before) would be invisible to collectAffected/topoSort and
    // a freshly-created cycle could slip through undetected.
    recomputeCell(addr);

    const affected = collectAffected(addr);
    const { order, cyclic } = topoSortAffected(affected);

    for (const a of order) {
      if (a !== addr) recomputeCell(a); // addr already done above
    }

    // Anything left over is part of a circular reference chain. We mark
    // them with the error but deliberately do NOT clear their graph
    // edges: those edges are exactly what lets the sheet notice, later,
    // that the cycle has been broken (e.g. someone replaces one of the
    // formulas with a plain value) and route a fresh recompute back to
    // these cells. Clearing the edges here would make #CIRCULAR! permanent
    // even after the user fixes it.
    for (const a of cyclic) {
      computed.set(a, { value: "", error: "#CIRCULAR!" });
    }

    return affected;
  }

  /* ===================================================================
     5. UI / VIEW
     =================================================================== */

  const sheetEl = document.getElementById("sheet");
  const formulaInput = document.getElementById("formula-input");
  const activeCellTag = document.getElementById("active-cell-tag");
  const statusMsg = document.getElementById("status-msg");
  const gridScroll = document.getElementById("grid-scroll");
  const clearBtn = document.getElementById("clear-btn");

  let selected = { row: 0, col: 0 };
  let editingAddr = null;       // addr currently being typed into (inline editor), or null
  let editorEl = null;          // the floating <input> element while editing

  // --- Build the table once -------------------------------------------
  function buildGrid() {
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const corner = document.createElement("th");
    corner.className = "corner";
    headRow.appendChild(corner);
    for (let c = 0; c < NUM_COLS; c++) {
      const th = document.createElement("th");
      th.className = "col-head";
      th.textContent = colIndexToLetters(c);
      th.dataset.col = c;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    sheetEl.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (let r = 0; r < NUM_ROWS; r++) {
      const tr = document.createElement("tr");
      const rowHead = document.createElement("th");
      rowHead.className = "row-head";
      rowHead.textContent = String(r + 1);
      rowHead.dataset.row = r;
      tr.appendChild(rowHead);

      for (let c = 0; c < NUM_COLS; c++) {
        const td = document.createElement("td");
        td.className = "cell";
        td.dataset.row = r;
        td.dataset.col = c;
        td.id = "td-" + addressKey(r, c);

        const inner = document.createElement("div");
        inner.className = "cell-inner";
        td.appendChild(inner);

        td.addEventListener("mousedown", (e) => {
          // mousedown (not click) so selection updates before any
          // blur/commit logic from a previous edit runs
          selectCell(r, c);
        });
        td.addEventListener("dblclick", () => beginEdit(r, c, null));

        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    sheetEl.appendChild(tbody);
  }

  function cellInnerEl(addr) {
    const td = document.getElementById("td-" + addr);
    return td ? td.querySelector(".cell-inner") : null;
  }

  // --- Rendering --------------------------------------------------------
  // Re-renders the *display* (not edit state) of a single cell from
  // the model. Called for every cell in the affected-set after a change.
  function renderCell(addr) {
    const td = document.getElementById("td-" + addr);
    if (!td) return;
    const inner = td.querySelector(".cell-inner");
    const { value, error } = getComputed(addr);

    td.classList.toggle("error-cell", !!error);

    if (error) {
      inner.textContent = error;
      inner.className = "cell-inner align-text";
      return;
    }

    if (typeof value === "number") {
      inner.textContent = formatNumber(value);
      inner.className = "cell-inner align-number";
    } else {
      inner.textContent = value;
      inner.className = "cell-inner align-text";
    }
  }

  function formatNumber(n) {
    if (Number.isInteger(n)) return String(n);
    // round to 6 dp to avoid float noise like 0.1 + 0.2 = 0.30000000000000004
    return String(Math.round(n * 1e6) / 1e6);
  }

  function renderAll() {
    for (let r = 0; r < NUM_ROWS; r++) {
      for (let c = 0; c < NUM_COLS; c++) {
        renderCell(addressKey(r, c));
      }
    }
  }

  // --- Selection ---------------------------------------------------------
  function selectCell(row, col) {
    if (editingAddr) commitEdit(true);

    document.querySelectorAll(".cell.selected").forEach((el) => el.classList.remove("selected"));
    document.querySelectorAll(".col-head.col-selected, .row-head.row-selected")
      .forEach((el) => el.classList.remove("col-selected", "row-selected"));
    clearPrecedentHighlight();

    selected = { row, col };
    const addr = addressKey(row, col);

    const td = document.getElementById("td-" + addr);
    td.classList.add("selected");
    document.querySelector(`.col-head[data-col="${col}"]`).classList.add("col-selected");
    document.querySelector(`.row-head[data-row="${row}"]`).classList.add("row-selected");

    activeCellTag.textContent = addr;
    formulaInput.value = getRaw(addr);
    formulaInput.classList.remove("has-error");
    showPrecedentHighlight(addr);
    setStatus("");
  }

  function showPrecedentHighlight(addr) {
    const deps = dependsOn.get(addr);
    if (!deps) return;
    for (const dep of deps) {
      const td = document.getElementById("td-" + dep);
      if (td) td.classList.add("precedent");
    }
  }

  function clearPrecedentHighlight() {
    document.querySelectorAll(".cell.precedent").forEach((el) => el.classList.remove("precedent"));
  }

  function scrollSelectedIntoView() {
    const td = document.getElementById("td-" + addressKey(selected.row, selected.col));
    if (td) td.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // --- Editing -------------------------------------------------------
  // Editing happens via a floating <input> placed exactly over the
  // target cell, so styling stays simple and the table layout never
  // shifts while typing.
  function beginEdit(row, col, initialValue) {
    const addr = addressKey(row, col);
    if (editingAddr && editingAddr !== addr) commitEdit(true);

    selectCell(row, col); // ensures formula bar / highlights are in sync

    editingAddr = addr;
    const td = document.getElementById("td-" + addr);

    editorEl = document.createElement("input");
    editorEl.className = "cell-editor";
    editorEl.value = initialValue !== null ? initialValue : getRaw(addr);
    td.appendChild(editorEl);
    editorEl.focus();
    editorEl.setSelectionRange(editorEl.value.length, editorEl.value.length);

    editorEl.addEventListener("input", () => {
      formulaInput.value = editorEl.value;
    });

    editorEl.addEventListener("keydown", (e) => handleEditorKeydown(e, row, col));
    editorEl.addEventListener("blur", () => {
      if (editingAddr === addr) commitEdit(true);
    });
  }

  function handleEditorKeydown(e, row, col) {
    if (e.key === "Enter") {
      e.preventDefault();
      commitEdit(true);
      moveSelection(e.shiftKey ? -1 : 1, 0);
    } else if (e.key === "Tab") {
      e.preventDefault();
      commitEdit(true);
      moveSelection(0, e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelEdit();
    }
  }

  function commitEdit(rerenderSelection) {
    if (!editingAddr) return;
    const addr = editingAddr;
    const value = editorEl.value;
    finishEditorEl();
    applyEdit(addr, value);
    if (rerenderSelection) {
      formulaInput.value = getRaw(addr);
      showPrecedentHighlight(addr); // deps may have changed
    }
  }

  function cancelEdit() {
    if (!editingAddr) return;
    const addr = editingAddr;
    finishEditorEl();
    formulaInput.value = getRaw(addr); // revert formula bar to stored value
  }

  function finishEditorEl() {
    if (editorEl && editorEl.parentNode) editorEl.parentNode.removeChild(editorEl);
    editorEl = null;
    editingAddr = null;
  }

  // The single place that actually writes a new value into the model
  // and reconciles the UI. Used by both inline cell editing and the
  // formula bar.
  function applyEdit(addr, value) {
    const affected = setCellContents(addr, value);
    for (const a of affected) renderCell(a);

    const { error } = getComputed(addr);
    setStatus(error ? describeError(error) : "");
    formulaInput.classList.toggle("has-error", !!error);

    // I'm saving to localStorage after every edit
    // This way the user's work is never lost if they refresh
    saveToStorage();
  }

  function describeError(code) {
    switch (code) {
      case "#CIRCULAR!": return "#CIRCULAR! — this cell is part of a circular reference.";
      case "#DIV/0!":    return "#DIV/0! — division by zero.";
      case "#REF!":      return "#REF! — refers to an invalid or errored cell.";
      case "#VALUE!":    return "#VALUE! — formula didn't evaluate to a number.";
      case "#NAME?":     return "#NAME? — unknown function name.";
      default:           return code + " — couldn't evaluate this formula.";
    }
  }

  function setStatus(msg) { statusMsg.textContent = msg; }

  // --- Keyboard navigation around the grid (when not editing) -------
  function moveSelection(dRow, dCol) {
    const row = Math.min(NUM_ROWS - 1, Math.max(0, selected.row + dRow));
    const col = Math.min(NUM_COLS - 1, Math.max(0, selected.col + dCol));
    selectCell(row, col);
    scrollSelectedIntoView();
  }

  document.addEventListener("keydown", (e) => {
    if (editingAddr) return; // editor's own handler deals with these keys

    const focusIsFormulaBar = document.activeElement === formulaInput;

    switch (e.key) {
      case "ArrowUp":    if (!focusIsFormulaBar) { e.preventDefault(); moveSelection(-1, 0); } break;
      case "ArrowDown":  if (!focusIsFormulaBar) { e.preventDefault(); moveSelection(1, 0); } break;
      case "ArrowLeft":  if (!focusIsFormulaBar) { e.preventDefault(); moveSelection(0, -1); } break;
      case "ArrowRight": if (!focusIsFormulaBar) { e.preventDefault(); moveSelection(0, 1); } break;
      case "Tab":
        e.preventDefault();
        moveSelection(0, e.shiftKey ? -1 : 1);
        break;
      case "Enter":
        e.preventDefault();
        if (focusIsFormulaBar) {
          applyEdit(addressKey(selected.row, selected.col), formulaInput.value);
          moveSelection(1, 0);
          formulaInput.focus();
        } else {
          beginEdit(selected.row, selected.col, null);
        }
        break;
      case "Delete":
      case "Backspace":
        if (!focusIsFormulaBar) {
          e.preventDefault();
          applyEdit(addressKey(selected.row, selected.col), "");
        }
        break;
      default:
        // Typing a printable character while a cell is selected (but not
        // already editing, and not focused in the formula bar) starts a
        // fresh edit, replacing the cell's contents — this matches how
        // Excel/Sheets behave.
        if (!focusIsFormulaBar && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          // I prevent the default so the character doesn't get typed twice
          // This is important for smooth UX when starting to type
          e.preventDefault();
          beginEdit(selected.row, selected.col, e.key);
        }
    }
  });

  formulaInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      formulaInput.value = getRaw(addressKey(selected.row, selected.col));
      formulaInput.blur();
    }
  });

  formulaInput.addEventListener("change", () => {
    applyEdit(addressKey(selected.row, selected.col), formulaInput.value);
  });

  // --- Clear All Button ------------------------------------------------
  // I'm adding a button to clear all data and reset the spreadsheet
  // This is useful if the user wants to start fresh
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      // I ask for confirmation so they don't accidentally lose work
      if (confirm("Are you sure? This will delete all data and cannot be undone.")) {
        clearAllData();
        renderAll();
        selectCell(0, 0);
        setStatus("All data cleared");
      }
    });
  }

  // --- Boot --------------------------------------------------------------
  function boot() {
    buildGrid();
    
    // I try to load saved data first
    // If there's nothing saved, this returns false and we proceed normally
    const loaded = loadFromStorage();
    
    // I recompute everything once, in a safe order: plain values first,
    // then anything else, repeated until stable. Simpler than a full
    // topo sort for a one-time initial load.
    for (let pass = 0; pass < 5; pass++) {
      for (let r = 0; r < NUM_ROWS; r++) {
        for (let c = 0; c < NUM_COLS; c++) {
          recomputeCell(addressKey(r, c));
        }
      }
    }
    
    renderAll();
    selectCell(0, 0);
  }

  boot();

})();