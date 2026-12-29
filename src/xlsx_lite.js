/* xlsx-lite: 零依赖 .xlsx 读取（zip 中央目录 + DecompressionStream + sheet XML）
 * 只做一件事：把某个工作表读成二维数组，够费率卡导入用；不处理样式、公式、图表。
 * 浏览器与 Node 18+ 通用（依赖全局 DecompressionStream / Blob / Response / TextDecoder）。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.XLSXLite = factory();
})(typeof self !== "undefined" ? self : this, function () {
  function u16(d, o) { return d[o] | (d[o + 1] << 8); }
  function u32(d, o) { return (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0; }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") throw new Error("当前环境不支持解压");
    const ds = new DecompressionStream("deflate-raw");
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function unzip(input) {
    const d = input instanceof Uint8Array ? input : new Uint8Array(input);
    let eocd = -1;
    const stop = Math.max(0, d.length - 66000);
    for (let i = d.length - 22; i >= stop; i--) {
      if (d[i] === 0x50 && d[i + 1] === 0x4b && d[i + 2] === 0x05 && d[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("不是有效的 .xlsx（zip 目录没找到）");
    const count = u16(d, eocd + 10);
    let off = u32(d, eocd + 16);
    const out = {};
    const dec = new TextDecoder("utf-8");
    for (let i = 0; i < count; i++) {
      if (u32(d, off) !== 0x02014b50) break;
      const method = u16(d, off + 10);
      const compSize = u32(d, off + 20);
      const nameLen = u16(d, off + 28);
      const extraLen = u16(d, off + 30);
      const cmtLen = u16(d, off + 32);
      const lo = u32(d, off + 42);
      const name = dec.decode(d.subarray(off + 46, off + 46 + nameLen));
      const lnameLen = u16(d, lo + 26);
      const lextraLen = u16(d, lo + 28);
      const start = lo + 30 + lnameLen + lextraLen;
      out[name] = { method: method, data: d.subarray(start, start + compSize) };
      off += 46 + nameLen + extraLen + cmtLen;
    }
    return out;
  }

  async function readText(files, name) {
    const f = files[name];
    if (!f) return null;
    const bytes = f.method === 0 ? f.data : await inflateRaw(f.data);
    return new TextDecoder("utf-8").decode(bytes);
  }

  function unescape(s) {
    return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
      .replace(/&amp;/g, "&");
  }

  function attr(tag, name) {
    const m = new RegExp(name + '="([^"]*)"').exec(tag);
    return m ? m[1] : null;
  }

  function colOf(ref) {
    const m = /^([A-Z]+)/.exec(ref || "");
    if (!m) return -1;
    let n = 0;
    for (let i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }

  function innerText(xml) {
    let out = "";
    const re = /<t[^>]*>([\s\S]*?)<\/t>/g;
    let m;
    while ((m = re.exec(xml))) out += m[1];
    return unescape(out);
  }

  function parseShared(xml) {
    if (!xml) return [];
    const out = [];
    const parts = xml.split("<si>");
    for (let i = 1; i < parts.length; i++) {
      const seg = parts[i].split("</si>")[0];
      out.push(innerText(seg));
    }
    return out;
  }

  function parseSheet(xml, shared) {
    const rows = [];
    let maxCol = 0;
    const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(xml))) {
      const rAttr = attr(rm[1], "r");
      const rIdx = rAttr ? (+rAttr - 1) : rows.length;
      const body = rm[2];
      const cells = [];
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      while ((cm = cellRe.exec(body))) {
        const attrs = cm[1] || "";
        const inner = cm[2] || "";
        const ref = attr(attrs, "r");
        const ci = ref ? colOf(ref) : cells.length;
        const t = attr(attrs, "t");
        let val = null;
        if (t === "s") {
          const v = /<v>\s*([\s\S]*?)\s*<\/v>/.exec(inner);
          val = v ? (shared[+v[1]] != null ? shared[+v[1]] : "") : "";
        } else if (t === "inlineStr") {
          val = innerText(inner);
        } else if (t === "str") {
          const v = /<v>\s*([\s\S]*?)\s*<\/v>/.exec(inner);
          val = v ? unescape(v[1]) : "";
        } else if (t === "b") {
          const v = /<v>\s*([\s\S]*?)\s*<\/v>/.exec(inner);
          val = v ? v[1] === "1" : null;
        } else if (t === "e") {
          val = null;
        } else {
          const v = /<v>\s*([\s\S]*?)\s*<\/v>/.exec(inner);
          val = v && v[1] !== "" ? +v[1] : null;
          if (val !== null && !isFinite(val)) val = unescape(v[1]);
        }
        cells[ci] = val;
        if (ci + 1 > maxCol) maxCol = ci + 1;
      }
      rows[rIdx] = cells;
    }
    const grid = [];
    for (let r = 0; r < rows.length; r++) {
      const src = rows[r] || [];
      const line = new Array(maxCol);
      for (let c = 0; c < maxCol; c++) line[c] = src[c] == null ? "" : src[c];
      grid.push(line);
    }
    return grid;
  }

  async function sheetsOf(files) {
    const wb = await readText(files, "xl/workbook.xml");
    const rels = await readText(files, "xl/_rels/workbook.xml.rels");
    const map = {};
    if (rels) {
      const re = /<Relationship\b([^>]*)\/>/g;
      let m;
      while ((m = re.exec(rels))) {
        const id = attr(m[1], "Id");
        let target = attr(m[1], "Target") || "";
        target = target.replace(/^\/?xl\//, "").replace(/^\//, "");
        if (id) map[id] = "xl/" + target;
      }
    }
    const list = [];
    if (wb) {
      const re = /<sheet\b([^>]*)\/>/g;
      let m;
      while ((m = re.exec(wb))) {
        const name = unescape(attr(m[1], "name") || "");
        const rid = attr(m[1], "r:id") || attr(m[1], "id");
        list.push({ name: name, file: map[rid] || null });
      }
    }
    return list;
  }

  async function read(input, wantSheet) {
    const files = await unzip(input);
    const list = await sheetsOf(files);
    const shared = parseShared(await readText(files, "xl/sharedStrings.xml"));
    let target = null;
    if (wantSheet) target = list.find(s => s.name === wantSheet);
    if (!target && list.length) target = list[0];
    if (!target || !target.file) throw new Error("工作表没找到");
    const xml = await readText(files, target.file);
    return { sheets: list.map(s => s.name), name: target.name, grid: parseSheet(xml || "", shared) };
  }

  /* ---------------- 写：生成模板用的最小 xlsx（store 不压缩 + inlineStr） ---------------- */
  const CRC_T = (function () {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function xmlEsc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function colName(i) {
    let s = "";
    i = i + 1;
    while (i > 0) {
      const m = (i - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      i = Math.floor((i - 1) / 26);
    }
    return s;
  }

  function sheetViewsXml(freeze) {
    if (!freeze) return "";
    return '<sheetViews><sheetView workbookViewId="0">' +
      '<pane ySplit="' + freeze + '" topLeftCell="A' + (freeze + 1) +
      '" activePane="bottomLeft" state="frozen"/>' +
      "</sheetView></sheetViews>";
  }

  function colsXml(cols) {
    if (!cols || !cols.length) return "";
    return "<cols>" + cols.map((w, i) =>
      '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'
    ).join("") + "</cols>";
  }

  function cellXml(v, ref) {
    let style = null;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      style = v.s;
      v = v.v;
    }
    const sAttr = style != null ? ' s="' + style + '"' : "";
    if (v == null || v === "") return '<c r="' + ref + '"' + sAttr + "/>";
    if (typeof v === "number" && isFinite(v)) {
      return '<c r="' + ref + '"' + sAttr + "><v>" + v + "</v></c>";
    }
    return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' +
      xmlEsc(v) + "</t></is></c>";
  }

  function sheetXml(rows, opts) {
    opts = opts || {};
    const out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      sheetViewsXml(opts.freeze),
      '<sheetFormatPr defaultRowHeight="15"/>',
      colsXml(opts.cols),
      "<sheetData>"];
    (rows || []).forEach((r, ri) => {
      const rowAttr = ri === 0 ? ' ht="26" customHeight="1"' : "";
      out.push('<row r="' + (ri + 1) + '"' + rowAttr + ">");
      (r || []).forEach((v, ci) => {
        out.push(cellXml(v, colName(ci) + (ri + 1)));
      });
      out.push("</row>");
    });
    out.push("</sheetData>");
    if (opts.filter && rows.length) {
      const lastCol = colName((rows[0] || []).length - 1);
      out.push('<autoFilter ref="A1:' + lastCol + rows.length + '"/>');
    }
    out.push("</worksheet>");
    return out.join("");
  }

  function stylesXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="0%"/></numFmts>' +
      '<fonts count="2">' +
      '<font><sz val="11"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF1F4E23"/><name val="Calibri"/></font>' +
      "</fonts>" +
      '<fills count="3">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFD9EAD3"/><bgColor indexed="64"/></patternFill></fill>' +
      "</fills>" +
      '<borders count="2">' +
      "<border><left/><right/><top/><bottom/></border>" +
      '<border><left style="thin"><color rgb="FFD9D9D9"/></left>' +
      '<right style="thin"><color rgb="FFD9D9D9"/></right>' +
      '<top style="thin"><color rgb="FFD9D9D9"/></top>' +
      '<bottom style="thin"><color rgb="FFD9D9D9"/></bottom></border>' +
      "</borders>" +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="4">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
      "</cellXfs>" +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      "</styleSheet>";
  }

  function zipStore(files) {
    const enc = new TextEncoder();
    const dosTime = 0, dosDate = ((2026 - 1980) << 9) | (12 << 5) | 2;
    const parts = [], central = [];
    let offset = 0;
    files.forEach(f => {
      const nm = enc.encode(f.name), data = f.data, crc = crc32(data);
      const lh = new Uint8Array(30 + nm.length), dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true); dv.setUint16(10, dosTime, true); dv.setUint16(12, dosDate, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
      dv.setUint16(26, nm.length, true); dv.setUint16(28, 0, true);
      lh.set(nm, 30);
      parts.push(lh, data);
      central.push({ nm: nm, crc: crc, size: data.length, off: offset });
      offset += lh.length + data.length;
    });
    const cd = [];
    let cdSize = 0;
    central.forEach(c => {
      const ch = new Uint8Array(46 + c.nm.length), dv = new DataView(ch.buffer);
      dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true);
      dv.setUint16(8, 0x0800, true); dv.setUint16(10, 0, true);
      dv.setUint16(12, dosTime, true); dv.setUint16(14, dosDate, true);
      dv.setUint32(16, c.crc, true); dv.setUint32(20, c.size, true); dv.setUint32(24, c.size, true);
      dv.setUint16(28, c.nm.length, true);
      dv.setUint32(42, c.off, true);
      ch.set(c.nm, 46);
      cd.push(ch);
      cdSize += ch.length;
    });
    const eo = new Uint8Array(22), dv = new DataView(eo.buffer);
    dv.setUint32(0, 0x06054b50, true);
    dv.setUint16(8, central.length, true); dv.setUint16(10, central.length, true);
    dv.setUint32(12, cdSize, true); dv.setUint32(16, offset, true);
    const all = parts.concat(cd, [eo]);
    let total = 0;
    all.forEach(p => { total += p.length; });
    const out = new Uint8Array(total);
    let o = 0;
    all.forEach(p => { out.set(p, o); o += p.length; });
    return out;
  }

  /* sheets: [{name, rows:[[...]]}] → Blob(.xlsx)；只写第一个工作表足够模板用 */
  function write(sheets) {
    const enc = new TextEncoder();
    const sh = (sheets && sheets[0]) || { name: "Sheet1", rows: [] };
    const name = String(sh.name || "Sheet1").replace(/[\\\/\?\*\[\]:]/g, " ").slice(0, 31);
    const files = [
      { name: "[Content_Types].xml", data: enc.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        "</Types>") },
      { name: "_rels/.rels", data: enc.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        "</Relationships>") },
      { name: "xl/workbook.xml", data: enc.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        '<sheet name="' + xmlEsc(name) + '" sheetId="1" r:id="rId1"/></sheets></workbook>') },
      { name: "xl/_rels/workbook.xml.rels", data: enc.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        "</Relationships>") },
      { name: "xl/styles.xml", data: enc.encode(stylesXml()) },
      { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheetXml(sh.rows, sh)) }
    ];
    return new Blob([zipStore(files)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }

  return { read: read, write: write, parseSheet: parseSheet, parseShared: parseShared, unzip: unzip };
});
