// config.js
// Every tunable setting lives here so the grid can be resized for testing
// without hunting through the rest of the code. Nothing outside this file
// should hard-code 10, 20, or the error strings.

const CONFIG = {
  COLUMNS: 10,            // 10 columns => A .. J
  ROWS: 20,              // 20 rows    => 1 .. 20

  ERRORS: {
    CIRCULAR: '#CIRCULAR!', // a cell ends up depending on itself
    DIV_ZERO: '#DIV/0!',    // division by zero
    VALUE:    '#VALUE!',    // arithmetic on text
    SYNTAX:   '#ERROR!',    // invalid formula syntax
  },
};

