"use strict";

window.RegionGenes = (() => {
  const workerUrl = new URL("region-genes.worker.js", document.currentScript.src);
  workerUrl.search = new URL(document.currentScript.src).search;
  const pageSize = 100;
  let worker = null, workerGenome = "", request = 0, query = null, page = 0;
  let rows = [], sources = [];

  function clear() {
    request++;
    query = null;
    rows = [];
    page = 0;
    $("#region-status").textContent = "";
    $("#region-results").hidden = true;
    $("#region-rows").replaceChildren();
  }

  // 起点、终点可以不填：不填起点从 1 开始，不填终点到序列末尾，两个都不填就列出整条染色体的基因。
  // 返回数字；没填返回 undefined；填了但不是正整数返回 null。
  // Start and End are optional: an empty Start means 1 and an empty End means the end of the sequence, so leaving
  // both empty lists every gene on the chromosome. Returns the number, undefined for an empty field, or null for
  // anything that is not a whole number of at least 1.
  function coordinate(value) {
    const text = value.trim();
    if (!text) return undefined;
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return null;
    const number = Number(text.replaceAll(",", ""));
    return Number.isSafeInteger(number) && number >= 1 ? number : null;
  }

  function readForm() {
    const genome = $("#region-genome").value;
    const typed = $("#region-chr").value.trim();
    // "3", "chr3", "Chr03" and the source name "CHR_03" all mean Chr03 (the worker indexes them the same way).
    const numbered = /^(?:chr_?)?0*(\d{1,2})$/i.exec(typed);
    const chr = numbered ? "Chr" + numbered[1].padStart(2, "0") : typed;
    const start = coordinate($("#region-start").value), end = coordinate($("#region-end").value);
    if (!genome || !chr || start === null || end === null || (start !== undefined && end !== undefined && start > end)) {
      $("#region-status").textContent = "Choose an annotation and chromosome. Start and End are optional; when given, "
        + "they must be whole numbers of at least 1, with Start at or before End.";
      return null;
    }
    return { genome, chr, start, end };
  }

  function descriptionCell(gene) {
    const values = gene.descriptions, first = values.findIndex(Boolean);
    const missing = "No description available";
    const summary = el("summary", { class: "small" },
      first >= 0 ? el("span", { class: "muted", translate: "no" }, sources[first] + " · ") : null,
      el("span", {}, "Descriptions by source"),
      el("span", { class: "visually-hidden", translate: "no" }, " · " + gene.id));
    const list = el("dl", {}, sources.flatMap((source, i) => [
      el("dt", { translate: "no" }, source),
      el("dd", values[i] ? { translate: "no" } : { class: "muted" }, values[i] || missing),
    ]));
    return el("td", {},
      first >= 0 ? el("span", { translate: "no" }, values[first]) : el("span", { class: "muted" }, missing),
      el("details", { class: "region-descriptions" }, summary, list));
  }

  function renderPage() {
    const first = page * pageSize, last = Math.min(first + pageSize, rows.length);
    // data-label 是手机卡片上的列名（那里不显示表头），和表头用同样的文字
    // data-label names the column on the phone cards, where the header row is not shown; same texts as the header
    // SunesonDecker2025 有 28 个合并基因，ID 是几个旧 ID 用逗号连起来的（最长 59 个字符）：允许在逗号后换行
    // SunesonDecker2025 has 28 merged genes whose ID is several old IDs joined by commas (up to 59 characters):
    // let such an ID wrap after its commas.
    const idCell = (gene) => {
      const link = geneLink(gene.id, query.genome), merged = gene.id.includes(",");
      if (merged) link.replaceChildren(...gene.id.split(",").flatMap((part, i) => (i ? [",", el("wbr"), part] : [part])));
      return el("td", { translate: "no", class: merged ? "region-merged-id" : null }, link);
    };
    $("#region-rows").replaceChildren(...rows.slice(first, last).map((gene) => el("tr", {},
      idCell(gene),
      el("td", { class: "num", "data-label": "Start (bp)" }, fmt.int(gene.start)),
      el("td", { class: "num", "data-label": "End (bp)" }, fmt.int(gene.end)),
      el("td", { "data-label": "Strand" }, gene.strand || "–"),
      el("td", { "data-label": "Arabidopsis symbol / ID" }, el("span", { translate: "no" }, gene.symbol || "–")),
      descriptionCell(gene))));
    $("#region-pages").hidden = rows.length <= pageSize;
    $("#region-page").textContent = fmt.int(first + 1) + "–" + fmt.int(last) + " / " + fmt.int(rows.length);
    $("#region-prev").disabled = !page;
    $("#region-next").disabled = last >= rows.length;
  }

  function search(region) {
    query = region;
    const { genome, chr, start, end } = region;
    const path = "tables/" + encodeURIComponent(genome) + "/" + encodeURIComponent(genome) + "_gene_annotation.csv.gz";
    const url = new URL(path, new URL(CONFIG.functionBase, document.baseURI)).href;
    const failed = () => { $("#region-status").textContent = "Could not read the annotation table. Try the search again."; };
    try {
      if (!worker || workerGenome !== genome) {
        const nextWorker = new Worker(workerUrl);
        worker?.terminate();
        worker = nextWorker;
        workerGenome = genome;
      }
      const currentWorker = worker;
      worker.onerror = () => {
        if (worker !== currentWorker) return;
        worker.terminate();
        worker = null;
        if (query) failed();
      };
      worker.onmessage = ({ data }) => {
        if (data.request !== request || worker !== currentWorker) return;
        if (data.error) { failed(); return; }
        rows = data.rows;
        sources = data.sources;
        if (!data.known) {
          $("#region-status").textContent = genomeLabel(genome) + " has no genes on a sequence named " + chr
            + ". Chromosomes are Chr01 to Chr20; a scaffold ID must be typed exactly as in the annotation.";
          return;
        }
        const count = fmt.int(rows.length) + (rows.length === 1 ? " gene" : " genes");
        const where = start === undefined && end === undefined ? chr + " · whole " + (isChromosome(chr) ? "chromosome" : "sequence")
          : end === undefined ? chr + " from " + fmt.int(start) + " bp to the end"
          : fmt.loc(chr, start ?? 1, end) + " bp";
        $("#region-status").textContent = genomeLabel(genome) + " · " + where + " · " + count;
        if (rows.length) {
          $("#region-results").hidden = false;
          renderPage();
        }
      };
      $("#region-status").textContent = "Reading the gene annotation table. The first search in each annotation downloads its compressed table.";
      worker.postMessage({ request, url, chr, start: start ?? 1, end: end ?? Number.MAX_SAFE_INTEGER });
    } catch (error) { failed(); }
  }

  function open(params) {
    clear();
    $("#region-panel").hidden = false;
    $("#region-link").setAttribute("aria-current", "page");
    const genome = params.get("region") || $("#region-genome").options[0].value;
    $("#region-genome").value = genome;
    $("#region-chr").value = params.get("chr") ?? "Chr01";
    $("#region-start").value = params.get("start") || "";
    $("#region-end").value = params.get("end") || "";
    // 只有 #region（顶栏的链接）时只显示表单；地址里带了染色体就查询，没有起点、终点就是整条染色体
    // A bare #region (the top-bar link) only shows the form. A link that names a chromosome runs the search; without
    // start and end that is the whole chromosome.
    if (params.has("chr") || params.has("start") || params.has("end")) {
      const region = readForm();
      if (region) search(region);
    }
  }

  function close() {
    if ($("#region-panel").hidden) return;
    clear();
    $("#region-panel").hidden = true;
    $("#region-link").removeAttribute("aria-current");
  }

  function init() {
    $("#region-link").hidden = false;
    $("#region-genome").replaceChildren(...displayGenomes().map((g) => el("option", { value: g }, genomeLabel(g))));
    // All 18 annotation tables use Chr01–Chr20. The input also accepts a scaffold ID.
    $("#region-chromosomes").replaceChildren(...Array.from({ length: 20 }, (_, i) =>
      el("option", { value: "Chr" + String(i + 1).padStart(2, "0") })));
    $("#region-form").addEventListener("input", clear);
    $("#region-form").addEventListener("submit", (event) => {
      event.preventDefault();
      clear();
      const region = readForm();
      if (!region) return;
      const { genome, chr, start, end } = region;
      const link = new URLSearchParams({ region: genome, chr });
      if (start !== undefined) link.set("start", start);
      if (end !== undefined) link.set("end", end);
      const hash = "#" + link;
      if (hash === location.hash) search(region); else location.hash = hash;
    });
    $("#region-prev").addEventListener("click", () => { if (page > 0) { page--; renderPage(); } });
    $("#region-next").addEventListener("click", () => {
      if ((page + 1) * pageSize < rows.length) { page++; renderPage(); }
    });
  }

  return { init, open, close };
})();
