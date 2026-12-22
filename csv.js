// Reading and writing bacs.csv, with the same rules as the KiCad plugin (stock.py):
// any file the plugin accepts must open here, and saving must not change what the user did not touch.
// No Electron here, so that it can be tested with `npm test`.

// Columns of a new file (an empty CSV).
const COLUMNS = ["bin", "type", "value", "package", "mpn", "farnell", "voltage", "tolerance", "technology", "power"];
// French names of the columns, in the files made up to version 1.2: still read, and kept when saving.
const FRENCH = { bin: "bac", value: "valeur", package: "boitier", voltage: "tension", technology: "technologie", power: "puissance" };
const FROM_FRENCH = Object.fromEntries(Object.entries(FRENCH).map(([name, french]) => [french, name]));

// ---------- encoding ----------
// Excel often saves CSV files in Windows-1252 instead of UTF-8.
const CP1252 = new TextDecoder("windows-1252");
const CP1252_BYTES = new Map(Array.from({ length: 256 }, (_, b) => [CP1252.decode(Uint8Array.of(b)), b]));

function decode(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: buf.subarray(3).toString("utf8"), encoding: "utf8-bom" };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf), encoding: "utf8" };
  } catch {
    return { text: CP1252.decode(buf), encoding: "cp1252" };
  }
}

function encode(text, encoding) {
  if (encoding === "cp1252") {
    const bytes = Array.from(text, (ch) => CP1252_BYTES.get(ch));
    if (!bytes.includes(undefined)) return Buffer.from(bytes);
    // A character that Windows-1252 does not have (Ω…): switch to UTF-8 with BOM, which Excel and the plugin both read.
    encoding = "utf8-bom";
  }
  return Buffer.from((encoding === "utf8-bom" ? "\ufeff" : "") + text, "utf8");
}

// ---------- parsing ----------
// The separator (, ; or tab) is the most frequent one in the first line.
function detectDelimiter(text) {
  const first = text.split(/\r\n|\r|\n/, 1)[0];
  const count = (d) => first.split(d).length - 1;
  return [";", ",", "\t"].reduce((best, d) => (count(d) > count(best) ? d : best), first ? ";" : ",");
}

function parseRows(text, delimiter) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true; // elsewhere it is a plain character (inches…)
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const quote = (v, delimiter = ",") =>
  (v.includes(delimiter) || /["\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// "Boîtier" -> "boitier", " MPN " -> "mpn"
const plain = (h) => h.trim().toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

// Columns of a header, in English: ["Bac", "Valeur"] -> ["bin", "value"]. In a file that has a column under both
// names, the French one counts and the other is left alone.
function columnNames(header) {
  const names = header.map(plain);
  return names.map((n) => (names.includes(FRENCH[n]) ? "" : FROM_FRENCH[n] ?? n));
}

// `french`: the columns have their French names.
// Returns { header, columns, rows, raw, others, bin, french, delimiter, encoding, newline }, or throws if this is not a stock file.
// `rows` are the parts (`raw`: the same as they are in the file, not padded to the header). Comments (# in the first column) and lines without a bin are not parts: they are kept
// in `others`, with the number of parts before them, to be written back at the same place.
function parseStock(buf) {
  const { text, encoding } = decode(buf);
  const delimiter = detectDelimiter(text);
  const [header = COLUMNS.slice(), ...lines] = parseRows(text, delimiter);
  const columns = columnNames(header);
  const bin = columns.indexOf("bin");
  if (bin < 0) throw new Error(`No "bin" (or "bac") column in the first line (${header.join(delimiter)}).`);
  const rows = [], raw = [], others = [];
  for (const cells of lines) {
    const loc = (cells[bin] || "").trim();
    if (!loc || loc.startsWith("#")) { others.push({ after: rows.length, cells }); continue; }
    raw.push(cells);
    // Short lines are fine: their last columns are empty.
    rows.push(cells.concat(Array(Math.max(0, header.length - cells.length)).fill("")));
  }
  return { header, columns, rows, raw, others, bin, french: plain(header[bin]) === FRENCH.bin, delimiter, encoding, newline: text.includes("\r\n") ? "\r\n" : "\n" };
}

// The file `stock` with its parts replaced by `rows`. `src[i]` is the index in stock.rows of the part rows[i] comes
// from, or null for a new part. Parts stay in file order, new ones at the end.
function formatStock(stock, rows, src) {
  const at = new Map();
  const same = (a, b) => a.length === b.length && a.every((c, i) => c === b[i]);
  rows.forEach((r, i) => { if (src[i] != null) at.set(src[i], same(r, stock.rows[src[i]]) ? stock.raw[src[i]] : r); });
  const added = rows.filter((_, i) => src[i] == null);
  const out = [stock.header];
  for (let i = 0; i <= stock.rows.length; i++) {
    for (const o of stock.others) if (o.after === i) out.push(o.cells);
    if (at.has(i)) out.push(at.get(i));
  }
  out.push(...added);
  const text = out.map((r) => r.map((c) => quote(c, stock.delimiter)).join(stock.delimiter)).join(stock.newline) + stock.newline;
  return encode(text, stock.encoding);
}

module.exports = { COLUMNS, parseStock, formatStock, quote };
