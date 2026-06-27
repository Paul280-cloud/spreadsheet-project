// app.js — THE UI LAYER (DOM only; no formula maths lives here).
//
// The rule that keeps this project tidy: app.js never works out a value. When
// it needs to show a cell it asks Engine.getDisplay(ref). When the user edits,
// it tells Engine.setRaw(ref, text) and then re-reads every cell. That's the
// whole conversation between the screen and the brain.

(function () {
  const gridWrap   = document.getElementById('grid');
  const formulaBar = document.getElementById('formula-bar');
  const cellLabel  = document.getElementById('cell-label');

  const ERROR_CODES = Object.values(CONFIG.ERRORS);
  let selected = null;     // ref of the selected cell, e.g. "A1"
  const cells = {};        // ref -> the <td> element that shows it

  // ----- build the grid from CONFIG (never hard-code 10 or 20) -----
  function build() {
    const table = document.createElement('table');

    // header row: blank corner, then column letters A, B, C ...
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    headRow.appendChild(document.createElement('th'));
    for (let c = 0; c < CONFIG.COLUMNS; c++) {
      const th = document.createElement('th');
      th.textContent = Engine.colName(c);
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    // one row per spreadsheet row: a row-number header + one cell per column
    const tbody = document.createElement('tbody');
    for (let r = 1; r <= CONFIG.ROWS; r++) {
      const tr = document.createElement('tr');

      const rowHead = document.createElement('th');
      rowHead.textContent = r;
      tr.appendChild(rowHead);

      for (let c = 0; c < CONFIG.COLUMNS; c++) {
        const ref = Engine.colName(c) + r;
        const td = document.createElement('td');
        td.className = 'cell';
        td.dataset.ref = ref;
        td.addEventListener('click', () => select(ref));
        td.addEventListener('dblclick', () => focusBarAtEnd());
        cells[ref] = td;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    gridWrap.appendChild(table);
    refreshAll();
  }

  // Select a cell: the cell keeps showing its RESULT; the formula bar shows
  // its RAW contents. That split is exactly what the brief asks for.
  function select(ref) {
    selected = ref;
    cellLabel.textContent = ref;
    formulaBar.value = Engine.getRaw(ref);
    Object.values(cells).forEach((td) => td.classList.remove('selected'));
    cells[ref].classList.add('selected');
  }

  // Hand the typed text to the engine, then repaint the whole grid.
  function commit() {
    if (!selected) return;
    Engine.setRaw(selected, formulaBar.value);
    refreshAll();
  }

  // Re-read every cell's display value. (For a 200-cell grid this is instant;
  // see README for what a bigger grid would do instead.)
  function refreshAll() {
    Object.keys(cells).forEach((ref) => {
      const text = Engine.getDisplay(ref);
      const td = cells[ref];
      td.textContent = text;
      const isError = ERROR_CODES.includes(text);
      const isText  = text !== '' && !isError && Number.isNaN(Number(text));
      td.classList.toggle('error', isError);
      td.classList.toggle('text', isText);
    });
  }

  function focusBarAtEnd() {
    formulaBar.focus();
    const end = formulaBar.value.length;
    formulaBar.setSelectionRange(end, end);
  }

  // ----- editing through the formula bar -----
  formulaBar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { commit(); moveSelection('ArrowDown'); }
    if (e.key === 'Escape') { formulaBar.value = Engine.getRaw(selected); formulaBar.blur(); }
  });
  formulaBar.addEventListener('blur', commit);

  // ----- start typing while a cell is selected (feels like typing "into" it) -----
  document.addEventListener('keydown', (e) => {
    if (!selected || document.activeElement === formulaBar) return;

    if (e.key === 'Enter') { focusBarAtEnd(); e.preventDefault(); return; }

    if (e.key === 'Backspace' || e.key === 'Delete') {
      Engine.setRaw(selected, '');
      formulaBar.value = '';
      refreshAll();
      e.preventDefault();
      return;
    }

    if (e.key.startsWith('Arrow')) { moveSelection(e.key); e.preventDefault(); return; }

    // a single printable character begins a fresh edit with that character
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      formulaBar.value = e.key;
      focusBarAtEnd();
      e.preventDefault();
    }
  });

  // arrow-key navigation between cells
  function moveSelection(key) {
    if (!selected) return;
    const match = /^([A-Z]+)(\d+)$/.exec(selected);
    let col = Engine.colIndex(match[1]);
    let row = Number(match[2]);
    if (key === 'ArrowUp')    row--;
    if (key === 'ArrowDown')  row++;
    if (key === 'ArrowLeft')  col--;
    if (key === 'ArrowRight') col++;
    if (col < 0 || col >= CONFIG.COLUMNS || row < 1 || row > CONFIG.ROWS) return;
    const ref = Engine.colName(col) + row;
    select(ref);
    cells[ref].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  build();
})();
