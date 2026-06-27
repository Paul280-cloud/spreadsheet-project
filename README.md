# MiniSheet – Mini Spreadsheet Application

## Overview

MiniSheet is a browser-based spreadsheet application built using **HTML**, **CSS**, and **Vanilla JavaScript**. The project demonstrates the core concepts behind spreadsheet software by allowing users to enter numbers, text, and formulas into a grid of cells. The application automatically evaluates supported formulas, updates dependent cells, and provides a clean, beginner-friendly user interface.

The project was developed as part of a frontend software engineering learning exercise to strengthen JavaScript fundamentals, DOM manipulation, problem-solving, and application design.

---

## Team Members

* [Bheki Buthelezi]
* [Sijabulile Ncube]
* [Bafana Ndlovu]
* [Mhlengi Ngwenya]
* [Bao Kekana]

---

## Technologies Used

* HTML5
* CSS3
* Vanilla JavaScript (ES6)
* Local Storage API

---

## Features

### Spreadsheet Grid

* 10 columns (A–J)
* 20 rows (1–20)
* Dynamically generated grid

---

### Cell Editing

Users can:

* Click any cell
* Enter numbers
* Enter text
* Enter formulas beginning with `=`

Example:

```
=A1+B1
```

---

### Formula Bar

The formula bar displays the raw contents of the currently selected cell, making it easier to edit formulas without affecting the displayed result.

---

### Supported Mathematical Operators

The spreadsheet supports:

* Addition (`+`)
* Subtraction (`-`)
* Multiplication (`*`)
* Division (`/`)
* Parentheses (`()`)

Example:

```
=(A1+B1)*2
```

---

## Supported Functions

The spreadsheet supports the following functions:

### SUM

Adds all values within a range.

Example

```
=SUM(A1:A5)
```

---

### AVERAGE

Calculates the average value of a range.

Example

```
=AVERAGE(A1:A5)
```

---

### MIN

Returns the smallest number.

Example

```
=MIN(A1:A5)
```

---

### MAX

Returns the largest number.

Example

```
=MAX(A1:A5)
```

---

### COUNT

Counts the number of numeric values in a range.

Example

```
=COUNT(A1:A5)
```

---

## Automatic Recalculation

One of the main features of the spreadsheet is automatic recalculation.

For example:

```
A1 = 5
B1 = 10
C1 = =A1+B1
```

C1 displays:

```
15
```

If A1 changes from **5** to **20**, C1 automatically updates to **30** without needing to edit the formula again.

---

## Chained Formulas

The spreadsheet also supports chained calculations.

Example:

```
A1 = 5
B1 = 10
C1 = =A1+B1
D1 = =C1*2
```

If A1 changes, C1 recalculates first, followed by D1.

---

## Error Handling

The spreadsheet handles common spreadsheet errors gracefully, including:

* `#DIV/0!` – Division by zero
* `#VALUE!` – Invalid arithmetic involving text
* `#REF!` – Invalid cell reference
* `#NAME?` – Unknown function name
* `#CIRCULAR!` – Circular reference detected

---

## Data Persistence

The application uses **localStorage** to automatically save spreadsheet data in the browser.

This allows users to refresh the page without losing their work.

---

## Keyboard Navigation

Users can:

* Navigate using the arrow keys
* Press **Enter** to confirm edits
* Press **Tab** to move between cells
* Press **Esc** to cancel editing

---

## Project Structure

```
MiniSheet
│
├── index.html
├── style.css
├── script.js
└── README.md
```

---

## Design Approach

The JavaScript code is organised into logical sections to make it easier to understand and maintain:

1. Configuration & Addressing
2. Data Model
3. Formula Engine
4. Recalculation
5. User Interface

Separating these responsibilities makes the application easier to debug and extend.

---

## Running the Project

1. Clone the repository

```
git clone <repository-url>
```

2. Open the project folder.

3. Open **index.html** in your preferred web browser.

No additional installations or dependencies are required.

---

## Future Improvements

Potential enhancements include:

* Copy and paste support
* Additional spreadsheet functions
* Undo and redo
* CSV import/export
* Formula autocomplete
* Dark mode
* Larger configurable grids

---
