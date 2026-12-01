"use strict";

// Keep one annotation in the worker. Only the columns displayed by the region browser
// are retained from the much wider per-gene CSV (including its long GO fields).
const descriptionColumns = [
  ["At_best_description", "TAIR10"], ["sp_best_description", "Swiss-Prot"],
  ["refseq_best_description", "RefSeq Plant"], ["eggNOG_description", "eggNOG"],
];

// 没有可用蛋白的基因在表里保留了原始序列名（SunesonDecker2025 的 CHR_03、DH55V2 的 Chr3），和同一条染色体的
// 其他基因（Chr03）分开了；这里统一成 ChrNN，区间里才不会漏掉它们。
// Genes without a usable protein keep the source file's sequence name in the tables (CHR_03 in SunesonDecker2025,
// Chr3 in DH55V2), apart from the other genes of that chromosome (Chr03). Index them all as ChrNN, so that an
// interval lists them too. Checked for the 18 tables: these are the only names the rule changes.
const chromosomeName = (name) => name.replace(/^chr_?0*(\d{1,2})$/i, (all, number) => "Chr" + number.padStart(2, "0"));

async function readCatalog(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Annotation table HTTP " + response.status);
  const file = await response.blob();
  const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const bytes = magic[0] === 0x1f && magic[1] === 0x8b
    ? file.stream().pipeThrough(new DecompressionStream("gzip")) : file.stream();

  const chromosomes = new Map();
  let columns, columnCount;
  function addRecord(row) {
    if (!columns) {
      columnCount = row.length;
      columns = Object.fromEntries(row.map((name, i) => [name, i]));
      for (const name of ["gene_id", "chromosome", "start", "end", "strand", "At_Symbol",
        ...descriptionColumns.map(([key]) => key)]) {
        if (!(name in columns)) throw new Error("Missing annotation column " + name);
      }
      return;
    }
    if (row.length !== columnCount) throw new Error("Incomplete annotation row");
    const chr = chromosomeName(row[columns.chromosome]), start = Number(row[columns.start]), end = Number(row[columns.end]);
    if (!chr || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return;
    const descriptions = descriptionColumns.map(([key]) => {
      const value = row[columns[key]].trim();
      return value === "-" ? "" : value;
    });
    // Copy just the selected text into a fresh compact string. Storing regex slices
    // directly would keep their original uncompressed CSV chunks alive.
    const labels = JSON.stringify([row[columns.gene_id], row[columns.strand], row[columns.At_Symbol], descriptions]);
    if (!chromosomes.has(chr)) chromosomes.set(chr, []);
    chromosomes.get(chr).push({ start, end, labels });
  }

  // A field can contain commas, doubled quotes or newlines. Keep any unfinished
  // field for the next decoded chunk; accept both LF and CRLF record separators.
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\n)/y;
  let carry = "", row = [];
  function consume(chunk) {
    const text = carry + chunk;
    let end = 0, match;
    field.lastIndex = 0;
    while ((match = field.exec(text)) !== null) {
      end = field.lastIndex;
      row.push(match[1] === undefined ? match[2] : match[1].replace(/""/g, '"'));
      if (match[3] !== ",") { addRecord(row); row = []; }
    }
    carry = text.slice(end);
  }
  const reader = bytes.pipeThrough(new TextDecoderStream()).getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) consume(part.value);
  if (carry || row.length) consume("\n");
  if (carry || row.length || !columns) throw new Error("Invalid gene annotation CSV");
  for (const genes of chromosomes.values()) genes.sort((a, b) => a.start - b.start || a.end - b.end);
  return chromosomes;
}

let catalog;
self.onmessage = async ({ data }) => {
  const { request, url, chr, start, end } = data;
  try {
    catalog ||= readCatalog(url);   // the caller starts a fresh worker when the annotation changes
    // known：这套注释里有没有这个序列名。整条染色体只按名字查，打错名字时要能说清楚，而不是"0 个基因"。
    // known: whether the annotation has genes on a sequence of this name. A whole chromosome is asked for by name
    // alone, so a mistyped name must be told apart from an interval without genes.
    const known = (await catalog).has(chr);
    const genes = (await catalog).get(chr) || [];
    const rows = [];
    for (const gene of genes) {
      if (gene.start > end) break;
      if (gene.end < start) continue;
      const [id, strand, symbol, descriptions] = JSON.parse(gene.labels);
      rows.push({ id, start: gene.start, end: gene.end, strand, symbol, descriptions });
    }
    self.postMessage({ request, rows, known, sources: descriptionColumns.map(([, source]) => source) });
  } catch (error) {
    catalog = null;
    self.postMessage({ request, error: error.message });
  }
};
