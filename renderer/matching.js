"use strict";
// Finds the bin of a part in bacs.csv, with the same rules as the KiCad plugin (matching.py).
// The rules are checked by the same cases on both sides: test/matching_cases.json here and
// tests/matching_cases.json in the plugin are the same file. Change the rules and the cases together.
const Matching = (() => {
  // ---------- values ----------
  // Types whose value is a quantity, compared as a number (4k7 = 4.7k).
  const PASSIVES = new Set(["R", "C", "L", "FB", "Y", "RN", "CN"]);
  const MULT = { p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3, M: 1e6, meg: 1e6, k: 1e3, g: 1e9, r: 1, "": 1 };
  // Number, multiplier, digits after the multiplier (4k7), unit, then the end or a separator (100n/50V, 10k 1%).
  // Case matters: m is milli, M is mega.
  const VALUE_RE = /^(\d+)(?:\.(\d+))?\s*([Mm][Ee][Gg]|[pPnNuUmkKMgGrR])?(\d{1,3})?\s*(?:[Oo][Hh][Mm][Ss]?|Ω|[Hh][Zz]|[Ff]|[Hh])?(?=$|[\s/_;@(±%-])/;

  const round = (v) => Number(v.toPrecision(6));

  // "4k7", "100 nF", "100n/50V", "1MEG" -> number in base units; anything else -> null
  function parseValue(text) {
    const s = String(text || "").trim().replace(/[µμ]/g, "u").replace(/(\d),(\d)/g, "$1.$2");
    const m = VALUE_RE.exec(s);
    if (!m || (m[2] && m[4])) return null; // 4.7k5 is ambiguous
    const mult = m[3] || "";
    return parseFloat(`${m[1]}.${m[2] || m[4] || 0}`) * MULT[mult === "M" ? "M" : mult.toLowerCase()];
  }

  // The way values are written in bacs.csv: 100R, 49R9, 0R5, 4k7, 1M, 100n, 2u2. Other types or unreadable: unchanged.
  function formatValue(text, type) {
    text = String(text || "").trim();
    const t = normalizeType(type);
    const v = parseValue(text);
    if (!["R", "C", "L"].includes(t) || v == null) return text;
    if (v === 0) return t === "R" ? "0R" : "0";
    const prefixes = t === "R" ? [["G", 1e9], ["M", 1e6], ["k", 1e3], ["R", 1]]
      : [["", 1], ["m", 1e-3], ["u", 1e-6], ["n", 1e-9], ["p", 1e-12]];
    const [letter, factor] = prefixes.find(([, m]) => v >= m * (1 - 1e-9)) || prefixes.at(-1);
    const [int, dec] = String(Number((v / factor).toPrecision(4))).split(".");
    const out = dec ? `${int}${letter || "."}${dec}` : int + letter;
    const back = parseValue(out);
    return back == null || Math.abs(back - v) > Math.abs(v) * 1e-9 ? text : out;
  }

  // ---------- types and packages ----------
  // "R12" -> "R", "IC1" -> "U", "c" -> "C"
  function normalizeType(text) {
    const t = (/^[A-Za-z]+/.exec(String(text || "").trim())?.[0] || "").toUpperCase();
    return t === "IC" ? "U" : t;
  }

  const FOOTPRINT_PREFIXES = new Set(["R", "C", "L", "D", "LED", "CP", "F", "FB", "FUSE", "CRYSTAL", "SMD"]);
  const PACKAGE_ALIASES = { "SOT-23-3": "SOT-23", "SOT-223-3": "SOT-223" };

  // KiCad footprint name -> package: C_0603_1608Metric -> 0603, LQFP-48_7x7mm_P0.5mm -> LQFP-48. 0603 stays 0603.
  function normalizePackage(text) {
    const tokens = String(text || "").trim().split(":").at(-1).split("_").filter(Boolean);
    while (tokens.length > 1 && FOOTPRINT_PREFIXES.has(tokens[0].toUpperCase())) tokens.shift();
    if (!tokens.length) return "";
    let first = tokens[0];
    if (/^\d{4}$/.test(first)) return first;
    if (!/\d/.test(first) && tokens.length > 1) first = `${first}_${tokens[1]}`; // Elec_6.3x5.4
    let pkg = first.toUpperCase().replace(/-\d*EP$/, "");
    const ipc = /^SOT95P\d+X\d+-(\d)N$/.exec(pkg); // IPC-7351 name of a SOT-23
    if (ipc) pkg = ipc[1] === "3" ? "SOT-23" : `SOT-23-${ipc[1]}`;
    return PACKAGE_ALIASES[pkg] || pkg;
  }

  const normalizeCode = (text) => String(text || "").replace(/\s+/g, "").toUpperCase(); // MPN, Farnell code

  function valueKey(text, type) {
    const v = PASSIVES.has(normalizeType(type)) ? parseValue(text) : null;
    return v != null ? `num:${round(v)}` : `txt:${normalizeCode(text)}`;
  }

  // type + value + package, or null if one is missing
  function partKey(type, value, pkg) {
    const t = normalizeType(type), p = normalizePackage(pkg);
    return t && p && String(value || "").trim() ? `${t}|${valueKey(value, t)}|${p}` : null;
  }

  // ---------- ratings: voltage, tolerance, technology, power ----------
  const BEFORE = "(?<![A-Za-z0-9.])(?<!\\d,)"; // not stuck to a word: TP5V is not a voltage
  const bareNumber = (t) => {
    const m = /^\s*[±+]?\s*(\d+(?:[.,]\d+)?)\s*$/.exec(t);
    return m ? parseFloat(m[1].replace(",", ".")) : null;
  };
  const quantity = (unit) => {
    const re = new RegExp(`${BEFORE}(\\d+)(?:[.,](\\d+))?\\s*([mkK]?)${unit}(\\d*)(?![A-Za-z0-9])`);
    return (t) => {
      const m = re.exec(t);
      if (!m || (m[2] && m[4])) return null;
      return parseFloat(`${m[1]}.${m[2] || m[4] || 0}`) * { "": 1, m: 1e-3, k: 1e3, K: 1e3 }[m[3]];
    };
  };
  const volts = quantity("[Vv](?:DC|AC|dc|ac)?");
  const watts = quantity("[Ww]");
  const FRACTION_RE = new RegExp(`${BEFORE}(\\d+)\\s*/\\s*(\\d+)\\s*[Ww](?![A-Za-z])`);
  const PERCENT_RE = new RegExp(`${BEFORE}(\\d+(?:[.,]\\d+)?)\\s*%`);
  const inText = {
    tension: volts,
    tolerance: (t) => { const m = PERCENT_RE.exec(t); return m ? parseFloat(m[1].replace(",", ".")) : null; },
    puissance: (t) => { const m = FRACTION_RE.exec(t); return m && +m[2] ? m[1] / m[2] : watts(t); },
  };
  const NUMERIC = ["tension", "tolerance", "puissance"];
  const DIELECTRIC_RE = /(?<![A-Za-z0-9])(C0G|NP0|NPO|X[5-8][RSTP]|Y5V|Z5U|U2J)(?![A-Za-z0-9])/i;
  const TECHNOLOGY_ALIASES = {
    NP0: "C0G", NPO: "C0G", COG: "C0G",
    COUCHEEPAISSE: "THICKFILM", FILMEPAIS: "THICKFILM", COUCHEMINCE: "THINFILM", FILMMINCE: "THINFILM",
  };
  function normalizeTechnology(text) {
    const t = String(text || "").trim().toUpperCase().normalize("NFKD").replace(/\p{M}/gu, "")
      .replace(/\(.*?\)/g, "").replace(/[\s_\-/]+/g, "");
    return TECHNOLOGY_ALIASES[t] || t;
  }

  // Ratings written in the columns of a bacs.csv line (a bare number is accepted: 50 in the voltage column).
  function stockRatings(row) {
    const out = { technologie: normalizeTechnology(row.technologie) };
    for (const k of NUMERIC) {
      const t = String(row[k] || "");
      const v = bareNumber(t) ?? inText[k](t);
      out[k] = v == null ? null : round(v);
    }
    return out;
  }
  // Ratings asked for by a part, written in the value of a passive: 100n/50V X7R, 10k 1% 1/4W.
  function valueRatings(value, type) {
    const text = PASSIVES.has(type) ? String(value || "") : "";
    const out = { technologie: normalizeTechnology(DIELECTRIC_RE.exec(text)?.[0]) };
    for (const k of NUMERIC) {
      const v = inText[k](text);
      out[k] = v == null ? null : round(v);
    }
    return out;
  }
  // Why a stock line cannot be used for what is asked. A rating missing on either side excludes nothing.
  function ratingProblems(asked, offered) {
    const out = [];
    const both = (k) => asked[k] && offered[k];
    if (both("tension") && offered.tension < asked.tension) out.push(`voltage ${offered.tension}V < ${asked.tension}V`);
    if (both("tolerance") && offered.tolerance > asked.tolerance) out.push(`tolerance ${offered.tolerance}% > ${asked.tolerance}%`);
    if (both("puissance") && offered.puissance < asked.puissance) out.push(`power ${offered.puissance}W < ${asked.puissance}W`);
    if (both("technologie") && offered.technologie !== asked.technologie) out.push(`technology ${offered.technologie} ≠ ${asked.technologie}`);
    return out;
  }
  // Best first: ratings confirmed before unknown ones, then exact before oversized.
  const rank = (asked, offered) => [
    [...NUMERIC, "technologie"].filter((k) => asked[k] && !offered[k]).length,
    NUMERIC.filter((k) => asked[k] && offered[k] && offered[k] !== asked[k]).length,
  ];

  // ---------- search ----------
  const sameKind = (t) => (t === "LED" ? "D" : t);

  // A line found by its MPN or Farnell code whose type or value differs: the code of the symbol is probably
  // wrong (copied from another part), so the line is rejected. Another package or rating is only reported.
  function compare(part, row) {
    const rejected = [], reported = [];
    const type = normalizeType(row.type);
    if (type && part.type && sameKind(type) !== sameKind(part.type)) rejected.push(`type ${part.type} ≠ ${row.type}`);
    if (PASSIVES.has(part.type) && row.valeur) {
      const a = parseValue(part.value), b = parseValue(row.valeur);
      if (a != null && b != null && round(a) !== round(b)) rejected.push(`value ${part.value} ≠ ${row.valeur}`);
    }
    const pkg = normalizePackage(row.boitier), asked = normalizePackage(part.footprint);
    if (pkg && asked && pkg !== asked) reported.push(`package ${asked} ≠ ${pkg}`);
    reported.push(...ratingProblems(valueRatings(part.value, part.type), stockRatings(row)));
    return { rejected, reported };
  }

  const push = (map, key, row) => { if (key) map.set(key, [...(map.get(key) || []), row]); };

  // outsideTypes: types never kept in the drawers (connectors…). They are always outside, even if bacs.csv has no
  // line for them or gives them a bin; their line is still found, for its Farnell code.
  // rows: [{ bac, type, valeur, boitier, mpn, farnell, tension, tolerance, technologie, puissance }]
  function createIndex(rows, outsideTypes = []) {
    const outside = new Set(outsideTypes.map(normalizeType));
    const byMpn = new Map(), byFarnell = new Map(), byKey = new Map(), byValue = new Map();
    for (const row of rows) {
      push(byMpn, normalizeCode(row.mpn), row);
      push(byFarnell, normalizeCode(row.farnell), row);
      push(byKey, partKey(row.type, row.valeur, row.boitier), row);
      const t = normalizeType(row.type);
      if (t && !PASSIVES.has(t) && row.valeur && !normalizePackage(row.boitier)) push(byValue, `${t}|${valueKey(row.valeur, t)}`, row);
    }

    // part: { type, value, footprint, mpn, farnell } -> { rows (best first), via, alerts, outside }
    function find(part) {
      part = { ...part, type: normalizeType(part.type) };
      return { ...search(part), outside: outside.has(part.type) };
    }
    function search(part) {
      const alerts = [];
      const byCode = (map, code, name) => (map.get(normalizeCode(code)) || []).filter((row) => {
        const { rejected, reported } = compare(part, row);
        if (rejected.length) alerts.push(`${name} ${code} ignored: ${rejected.join(", ")} (bin ${row.bac})`);
        else alerts.push(...reported.map((m) => `${name} ${code}: ${m} (bin ${row.bac})`));
        return !rejected.length;
      });

      // The value of an IC is often its MPN; the value of a passive (100n) never is.
      const isQuantity = PASSIVES.has(part.type) && parseValue(part.value) != null;
      for (const mpn of new Set([part.mpn, isQuantity ? "" : part.value])) {
        const found = mpn ? byCode(byMpn, mpn, "MPN") : [];
        if (found.length) return { rows: found, via: "MPN", alerts };
      }
      const found = part.farnell ? byCode(byFarnell, part.farnell, "Farnell code") : [];
      if (found.length) return { rows: found, via: "Farnell code", alerts };

      const asked = valueRatings(part.value, part.type);
      const usable = [], excluded = [];
      for (const row of byKey.get(partKey(part.type, part.value, part.footprint)) || []) {
        const problems = ratingProblems(asked, stockRatings(row));
        if (problems.length) excluded.push(`bin ${row.bac} excluded: ${problems.join(", ")}`);
        else usable.push({ row, rank: rank(asked, stockRatings(row)) });
      }
      if (usable.length) {
        usable.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]);
        return { rows: usable.map((u) => u.row), via: "value + package", alerts };
      }
      alerts.push(...excluded);
      const named = part.value && byValue.get(`${part.type}|${valueKey(part.value, part.type)}`);
      if (named) return { rows: named, via: "value", alerts };
      return { rows: [], via: null, alerts };
    }
    return { find };
  }

  return { parseValue, formatValue, normalizeType, normalizePackage, valueKey, createIndex };
})();
if (typeof module !== "undefined") module.exports = Matching;
