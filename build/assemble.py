# -*- coding: utf-8 -*-
"""Assemble the single-file HTML calculator."""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TPL = os.path.join(ROOT, "src", "calculator.template.html")
CORE = os.path.join(ROOT, "src", "core.js")
XL = os.path.join(ROOT, "src", "xlsx_lite.js")
DATA = os.path.join(ROOT, "build", "calc_data.json")
OUT = os.path.join(ROOT, "index.html")

tpl = open(TPL, encoding="utf-8").read()
core = open(CORE, encoding="utf-8").read()
xl = open(XL, encoding="utf-8").read()
data = json.load(open(DATA, encoding="utf-8"))
data_json = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

assert "/*__CORE__*/" in tpl and "/*__DATA__*/ null" in tpl and "/*__XLSXLITE__*/" in tpl
html = (tpl.replace("/*__CORE__*/", core)
           .replace("/*__XLSXLITE__*/", xl)
           .replace("/*__DATA__*/ null", data_json))

open(OUT, "w", encoding="utf-8").write(html)
print("written", OUT, round(os.path.getsize(OUT) / 1024 / 1024, 2), "MB")
