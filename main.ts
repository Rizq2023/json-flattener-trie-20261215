// Fastest nested JSON flattener to dotted CSV.
// One JSON.parse, a path trie that caches each column's full dotted name and
// provisional index, sparse per-row cell pairs, one sorted remap at the end,
// and chunked writes. No per-row maps, no repeated path concatenation.
import * as fs from 'node:fs';

const inName = fs.readdirSync('/input')[0];
const rows = JSON.parse(fs.readFileSync('/input/' + inName, 'utf8'));

const colIndex = Object.create(null); // dotted path -> provisional index
const colNames = [];

function intern(path) {
  let idx = colIndex[path];
  if (idx === undefined) {
    idx = colNames.length;
    colIndex[path] = idx;
    colNames.push(path);
  }
  return idx;
}

const NEEDS_QUOTE = /[",\n\r]/;
function quoted(s) {
  // Only strings and array JSON can hold a comma, quote, LF or CR;
  // numbers, booleans and empty cells never need this test.
  return NEEDS_QUOTE.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function cellText(v) {
  const t = typeof v;
  if (t === 'string') return quoted(v);
  if (t === 'number') return '' + v;
  if (t === 'boolean') return v ? 'true' : 'false';
  if (v === null) return '';
  return quoted(JSON.stringify(v)); // arrays stay compact JSON, never flattened
}

// Trie node: children by raw key, cached dotted path, cached column index.
// A dotted key ("a.b") and a nested path (a -> b) are different nodes whose
// paths intern to the same column, exactly as the brief requires.
function makeNode(path) {
  return { kids: Object.create(null), path, idx: -1 };
}
const root = makeNode('');

// All rows' [columnIndex, finalCellText] pairs live in one flat array;
// rowStart[r]..rowStart[r+1] is row r's slice. One growing array beats
// thousands of small per-row arrays, and for-in avoids a keys array
// allocation per object (JSON.parse objects have no inherited enumerable
// properties, so for-in visits exactly the object's own keys).
const pairs = [];
const rowStart = new Array(rows.length + 1);

function walk(obj, node) {
  for (const k in obj) {
    const v = obj[k];
    let child = node.kids[k];
    if (child === undefined) {
      child = makeNode(node.path === '' ? k : node.path + '.' + k);
      node.kids[k] = child;
    }
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      walk(v, child); // plain object: flatten; {} names no column
    } else {
      if (child.idx < 0) child.idx = intern(child.path);
      pairs.push(child.idx, cellText(v));
    }
  }
}

for (let r = 0; r < rows.length; r++) {
  rowStart[r] = pairs.length;
  walk(rows[r], root);
}
rowStart[rows.length] = pairs.length;

// Header order is JavaScript's default string sort (UTF-16 code units).
const sorted = colNames.slice().sort();
const remap = new Array(colNames.length);
for (let i = 0; i < sorted.length; i++) remap[colIndex[sorted[i]]] = i;

function field(s) {
  return quoted(s); // header names follow the same quoting rule as cells
}

const outName = inName.endsWith('.in') ? inName.slice(0, -3) + '.out' : inName + '.out';
let fd;
try {
  fd = fs.openSync('/output/' + outName, 'w');
} catch {
  fs.mkdirSync('/output', { recursive: true });
  fd = fs.openSync('/output/' + outName, 'w');
}

const nCols = sorted.length;
let chunk = [sorted.map(field).join(',')];
for (let r = 0; r < rows.length; r++) {
  const cells = new Array(nCols); // holes join as empty cells
  for (let i = rowStart[r]; i < rowStart[r + 1]; i += 2) {
    cells[remap[pairs[i]]] = pairs[i + 1]; // already final, quoting done
  }
  chunk.push(cells.join(','));
  if (chunk.length >= 2048) {
    fs.writeSync(fd, chunk.join('\n') + '\n');
    chunk = [];
  }
}
if (chunk.length > 0) fs.writeSync(fd, chunk.join('\n') + '\n');
fs.closeSync(fd);
