# -*- coding: utf-8 -*-
"""Build calc_data.json.

数据来源目录：<项目根>/数据来源
  - 2.1 LGS 费率卡（末端）
  - 4.4 马来 / 泰国类目及税率对照表
  - 4.1 越南类目及税率对照表
  - Global Plus 价卡（国际段）
  - 数据来源.txt（官方直链）

所有 xlsx 都按「前缀 + 文件名里的版本日期」自动取最新文件；以后直接放新下载的
官方文件，重新跑本脚本即可，不需要改路径。
"""
import json
import os
import re

import openpyxl

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "数据来源")
SOURCE_FILE = os.path.join(DATA_DIR, "数据来源.txt")
OUT = os.path.join(ROOT, "build", "calc_data.json")


def _file_version(name):
    """从文件名里取 20261204 / 2026-12-04 / 20260813 这类版本日期。"""
    m = re.findall(r"(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})", name)
    if not m:
        return (0, 0, 0)
    return max(tuple(int(x) for x in item) for item in m)


def latest_data_file(prefix, keyword):
    """在数据来源目录里按前缀 + 关键词找最新版本；优先文件名日期，其次修改时间。"""
    if not os.path.isdir(DATA_DIR):
        raise SystemExit("数据来源目录不存在: " + DATA_DIR)
    hits = []
    for name in os.listdir(DATA_DIR):
        low = name.lower()
        if not low.endswith(".xlsx"):
            continue
        if not name.startswith(prefix):
            continue
        if keyword and keyword.lower() not in low:
            continue
        path = os.path.join(DATA_DIR, name)
        hits.append((_file_version(name), os.path.getmtime(path), path))
    if not hits:
        raise SystemExit("数据来源目录里找不到 %s*%s*.xlsx" % (prefix, keyword))
    hits.sort(key=lambda x: (x[0], x[1]))
    return hits[-1][2]


TARIFF_MY_TH = latest_data_file("4.4", "类目")
TARIFF_VN = latest_data_file("4.1", "越南")
RATECARD = latest_data_file("2.1", "LGS")
GP_CARD = latest_data_file("Global", "价卡")


def num(v):
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(str(v).strip().replace(",", ""))
    except (TypeError, ValueError):
        return None


def txt(v):
    return "" if v is None else str(v).strip()


def pct(v):
    n = num(v)
    if n is None:
        return None
    if abs(n) <= 1.0001:
        n *= 100
    return round(n, 4)


def read_sources(path):
    """解析「名称：https://...」格式的数据来源清单。"""
    rows = []
    if not os.path.exists(path):
        return rows
    with open(path, "r", encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            m = re.match(r"^(.+?)[：:]\s*(https?://\S+)\s*$", line)
            if m:
                rows.append(dict(name=m.group(1).strip(), url=m.group(2).strip()))
    return rows


# ---------------------------------------------------------------- 国际段：Global Plus（最新 1120 价卡）
# 表结构：A 重量(kg)，B..F = MY / PH / SG / TH / VN 的 Global Plus 价卡（当地币，直接可用）
gp_wb = openpyxl.load_workbook(GP_CARD, data_only=True)
gp_props = gp_wb.properties
gp_updated = gp_props.modified.strftime("%Y-%m-%d") if getattr(gp_props, "modified", None) else ""
f = gp_wb["Global Plus新价卡"]
GP_COL = {"MY": 2, "PH": 3, "SG": 4, "TH": 5, "VN": 6}   # B/C/D/E/F
gp = {}
for key, col in GP_COL.items():
    rows = []
    for r in range(3, f.max_row + 1):
        w = num(f.cell(row=r, column=1).value)
        v = num(f.cell(row=r, column=col).value)
        if w is None or v is None:
            continue
        rows.append([round(w, 4), round(v, 4)])
    gp[key] = rows

# ---------------------------------------------------------------- 末端：2.1 LGS 费率卡
rc = openpyxl.load_workbook(RATECARD, data_only=True)


def read_zones(ws, wcol, zone_cols, start_row):
    """zone_cols: [(col, name)]；按 wcol 读重量，重量连续为空 3 行即停。"""
    out = []
    for col, name in zone_cols:
        pts = []
        blanks = 0
        for r in range(start_row, ws.max_row + 1):
            w = num(ws.cell(row=r, column=wcol).value)
            if w is None:
                blanks += 1
                if blanks >= 3:
                    break
                continue
            blanks = 0
            v = num(ws.cell(row=r, column=col).value)
            if v is None:
                continue
            pts.append([round(w, 4), round(v, 4)])
        if len(pts) >= 5:
            out.append((name, pts))
    return out


lastmile = {}

# MY：表头 8，重量列 D，区域 E..S（11 个 WM + 4 个 EM）
ws = rc["LGS MY"]
cols = [(c, txt(ws.cell(row=8, column=c).value)) for c in range(5, 20)]
lastmile["MY"] = read_zones(ws, 4, [(c, n) for c, n in cols if n], 9)

# PH：9 行为大区（合并单元格，需向下继承），10 行为具体区域，重量列 E，数据自 11 行
ws = rc["LGS PH"]
cols, grp = [], ""
for c in range(6, 25):
    g = txt(ws.cell(row=9, column=c).value)
    if g:
        grp = g
    nm = txt(ws.cell(row=10, column=c).value)
    if nm:
        cols.append((c, f"{grp} · {nm}" if grp else nm))
    elif g:
        cols.append((c, g))
lastmile["PH"] = read_zones(ws, 5, cols, 11)

# SG：Economy（E/F 列）与 Standard（H/I 列）两张表，重量列分别为 E / H
ws = rc["LGS SG "]
lastmile["SG"] = read_zones(ws, 5, [(6, "Economy")], 9) + read_zones(ws, 8, [(9, "Standard")], 9)

# TH：重量列 E，区域 F/G/H = Bangkok / Upcountry / Remote
ws = rc["LGS TH"]
lastmile["TH"] = read_zones(ws, 5, [(6, "Bangkok"), (7, "Upcountry"), (8, "Remote")], 8)

# VN：重量列 F，区域 G 起（Metro- / NonMetro- / North- / Central- / South- × Rural/Urban）
ws = rc["LGS VN"]
cols = [(c, txt(ws.cell(row=7, column=c).value)) for c in range(7, 79)]
lastmile["VN"] = read_zones(ws, 6, [(c, n) for c, n in cols if n], 8)

# ---------------------------------------------------------------- 类目关税
cats = {}
wt = openpyxl.load_workbook(TARIFF_MY_TH, data_only=True)
for key, sheet, dc, vc, nc in (
    ("MY", "马来类目及税费对照表", 10, 11, 12),
    ("TH", "泰国类目及税费对照表", 11, 10, 12),
):
    ws = wt[sheet]
    rows = []
    for r in range(4, ws.max_row + 1):
        lv = [txt(ws.cell(row=r, column=c).value) for c in range(4, 10)]
        if not any(lv):
            continue
        path = " > ".join([x for x in lv if x])
        nett = pct(ws.cell(row=r, column=nc).value)
        if nett is None:
            continue
        rows.append([path, pct(ws.cell(row=r, column=dc).value),
                     pct(ws.cell(row=r, column=vc).value), nett])
    cats[key] = rows

# 越南 4.1：D..I 类目，K = HVG-Open/Closed，L = Duty，N = VAT，O = Nett
# 只有 HVG=Yes 的类目可卖高价值商品，Nett 才是有效的综合税率；
# HVG=No 的行 Nett 是 "/"，不能当作 0 参与高价值计算。
vn_wb = openpyxl.load_workbook(TARIFF_VN, data_only=True)
ws = vn_wb["越南类目及税率明细总表"]
rows = []
for r in range(2, ws.max_row + 1):
    hvg = txt(ws.cell(row=r, column=11).value).lower()
    if hvg != "yes":
        continue
    lv = [txt(ws.cell(row=r, column=c).value) for c in range(4, 10)]
    if not any(lv):
        continue
    path = " > ".join([x for x in lv if x != "-"])
    nett = pct(ws.cell(row=r, column=15).value)
    if nett is None:
        continue
    rows.append([path, pct(ws.cell(row=r, column=12).value),
                 pct(ws.cell(row=r, column=14).value), nett])
cats["VN"] = rows

# 越南表的修改总记录：取最新一条日期，写入数据版本
vn_updated = ""
try:
    log_ws = vn_wb["修改总记录"]
    dates = []
    for r in range(1, log_ws.max_row + 1):
        v = log_ws.cell(row=r, column=2).value
        if hasattr(v, "strftime"):
            dates.append(v.strftime("%Y-%m-%d"))
    vn_updated = max(dates) if dates else ""
except Exception:
    pass

# ---------------------------------------------------------------- 参数
# 费率口径：以官方《跨境卖家收费标准（佣金及活动服务费）》为准。
# 官方页给的是含税值；这里存不含税基数，页面里 含税 = 不含税 × (1 + VAT)。
# 2026-08-17 起 MY / SG / TH / VN 跨境履约订单另收 4% 技术支持费（TSF）；
# PH 仅 3PF 收 2%，本工具只算 LGS 跨境，所以 PH 的 TSF 为 0。
VAT = {"MY": 0.08, "SG": 0.0, "TH": 0.07, "PH": 0.12, "VN": 0.08}
COMM_INCL = {"MY": 0.1728, "SG": 0.14, "TH": 0.1605, "PH": 0.1008, "VN": 0.1512}
# Mall 商家佣金（含 VAT）：MY 18.36 / TH 18.19，SG / PH / VN 与非 Mall 相同
COMM_MALL_INCL = {"MY": 0.1836, "SG": 0.14, "TH": 0.1819, "PH": 0.1008, "VN": 0.1512}
# 支付手续费：VN 按官方收费标准 4.15%（旧版 6% 已废止）
PAY_INCL = {"MY": 0.0378, "SG": 0.03, "TH": 0.0321, "PH": 0.0224, "VN": 0.0415}
TSF_INCL = {"MY": 0.04, "SG": 0.04, "TH": 0.04, "VN": 0.04, "PH": 0.0}
# 订单处理费：每单固定金额（当地货币，含 VAT），不是比例；按《总费用》第 4 条
ORD_FEE = {"MY": 0, "SG": 0, "TH": 0, "PH": 5, "VN": 3000}
# 活动服务费拆三项：FSM 末端包邮 / 金币折扣 / 活动优惠券（都是含 VAT 值，按用户 2026-12-02 口径）
FSM_INCL = {"MY": 0.0, "SG": 0.0, "TH": 0.0428, "VN": 0.0, "PH": 0.029}
COIN_INCL = {"MY": 0.0, "SG": 0.03, "TH": 0.0214, "VN": 0.0324, "PH": 0.0224}
COUPON_INCL = {"MY": 0.0, "SG": 0.04, "TH": 0.0535, "VN": 0.0, "PH": 0.029}
# 每单封顶（当地货币）：菲律宾 FSM / 活动券 各 50 比索，其它不封顶
FSM_CAP = {"MY": 0, "SG": 0, "TH": 0, "VN": 0, "PH": 50}
COUPON_CAP = {"MY": 0, "SG": 0, "TH": 0, "VN": 0, "PH": 50}


def net_of(incl, k):
    return round(incl[k] / (1 + VAT[k]), 8)


# lowTax 口径：按《进口税》文档
#   MY LVG：售价/1.1×10% = 售价的 9.0909%（免关税，仅 10% SST）
#   SG LVG：GST 9%，计税基数 = 售价 + 买家实付运费（CIF）→ 税额 = 基数/(1+9%)×9%
#           SG 的 lowTax 存的是 GST 税率本身（9），引擎里再折算成 9/109 = 8.257% 基数
#           SG 高价值（>400 SGD）：只按售价计 9% GST
#   TH：起征点 1 泰铢，等于全部按类目高价值税率
#   VN LVG：售价/(1+10%)×10% = 9.0909%（越南类目表 VAT 全为 10%）
#   PH：0
# threshold 高价值包裹征收点：500 马币 / 400 新币 / 1 泰铢 / 100 万越南盾 / 菲律宾 NA
# maxPrice 平台最高商品价（当地币）：MY 6249 / SG 5348 / TH 48255 / VN 1000000 / PH 50000
countries = {
    "MY": dict(name="马来西亚", cur="MYR", sym="RM", dp=2, fx=1.6129,
               vat=VAT["MY"], comm=net_of(COMM_INCL, "MY"), commMall=net_of(COMM_MALL_INCL, "MY"),
               pay=net_of(PAY_INCL, "MY"),
               tsf=net_of(TSF_INCL, "MY"), fsm=net_of(FSM_INCL, "MY"), coin=net_of(COIN_INCL, "MY"),
               coupon=net_of(COUPON_INCL, "MY"), fsmCap=FSM_CAP["MY"], couponCap=COUPON_CAP["MY"],
               ordFee=ORD_FEE["MY"],
               lowTax=9.0909, threshold=500, maxPrice=6249, step=0.1),
    "SG": dict(name="新加坡", cur="SGD", sym="S$", dp=2, fx=5.1626,
               vat=VAT["SG"], comm=net_of(COMM_INCL, "SG"), commMall=net_of(COMM_MALL_INCL, "SG"),
               pay=net_of(PAY_INCL, "SG"),
               tsf=net_of(TSF_INCL, "SG"), fsm=net_of(FSM_INCL, "SG"), coin=net_of(COIN_INCL, "SG"),
               coupon=net_of(COUPON_INCL, "SG"), fsmCap=FSM_CAP["SG"], couponCap=COUPON_CAP["SG"],
               ordFee=ORD_FEE["SG"],
               lowTax=9.0, threshold=400, maxPrice=5348, step=0.1, taxMode="sg"),
    # 泰国：官方基础佣金 10.5%（含税 11.24%），后台家居类目实测 15%（含税 16.05%），
    # 默认按实测类目；输入框填的是不含税 15%，页面显示含税 16.05%。
    # 泰国起征点 1 泰铢（官方表），等于没有低价值豁免，实测 340 THB 也按 28.4% 计。
    "TH": dict(name="泰国", cur="THB", sym="฿", dp=0, fx=0.19720,
               vat=VAT["TH"], comm=net_of(COMM_INCL, "TH"), commMall=net_of(COMM_MALL_INCL, "TH"),
               pay=net_of(PAY_INCL, "TH"),
               tsf=net_of(TSF_INCL, "TH"), fsm=net_of(FSM_INCL, "TH"), coin=net_of(COIN_INCL, "TH"),
               coupon=net_of(COUPON_INCL, "TH"), fsmCap=FSM_CAP["TH"], couponCap=COUPON_CAP["TH"],
               ordFee=ORD_FEE["TH"],
               lowTax=6.54, threshold=1, maxPrice=48255, forceCat=True, step=1,
               catDefault=28.4, catDefaultName="家居 / 卫浴（后台实测 28.4%）"),
    "VN": dict(name="越南", cur="VND", sym="₫", dp=0, fx=0.00025632, suffix=True,
               vat=VAT["VN"], comm=net_of(COMM_INCL, "VN"), commMall=net_of(COMM_MALL_INCL, "VN"),
               pay=net_of(PAY_INCL, "VN"),
               tsf=net_of(TSF_INCL, "VN"), fsm=net_of(FSM_INCL, "VN"), coin=net_of(COIN_INCL, "VN"),
               coupon=net_of(COUPON_INCL, "VN"), fsmCap=FSM_CAP["VN"], couponCap=COUPON_CAP["VN"],
               ordFee=ORD_FEE["VN"],
               lowTax=9.0909, threshold=1000000, maxPrice=1000000, step=1000),
    "PH": dict(name="菲律宾", cur="PHP", sym="₱", dp=0, fx=0.10459,
               vat=VAT["PH"], comm=net_of(COMM_INCL, "PH"), commMall=net_of(COMM_MALL_INCL, "PH"),
               pay=net_of(PAY_INCL, "PH"),
               tsf=0.0, fsm=net_of(FSM_INCL, "PH"), coin=net_of(COIN_INCL, "PH"),
               coupon=net_of(COUPON_INCL, "PH"), fsmCap=FSM_CAP["PH"], couponCap=COUPON_CAP["PH"],
               ordFee=ORD_FEE["PH"],
               lowTax=0.0, threshold=None, maxPrice=50000, step=1),
}
# 默认末端区域（取主城区/首都圈）
DEFAULT_ZONE = {"MY": "WM-KV", "SG": "Standard", "TH": "Upcountry",
                "VN": "Metro-HoChiMinh-Urban", "PH": "Metro Manila"}
for k, want in DEFAULT_ZONE.items():
    names = [n for n, _ in lastmile[k]]
    pick = 0
    hit = False
    for i, n in enumerate(names):
        if want.lower() in n.lower():
            pick = i
            hit = True
            break
    if not hit:
        print("WARN 默认区域未命中:", k, want, names[:5])
    countries[k]["zone"] = pick

# ---------------------------------------------------------------- 2.1 费率卡版本信息
# Changes 表按版本从新到旧排列；取每站最近一次“末端”变更（排除大件），
# 这样 v63 这种只改国际段的版本不会被误当成末端版本。
changes_ws = rc["Changes"]
changes = []
for r in range(3, changes_ws.max_row + 1):
    ver = txt(changes_ws.cell(row=r, column=2).value)
    dt = changes_ws.cell(row=r, column=3).value
    note = txt(changes_ws.cell(row=r, column=4).value)
    if ver and hasattr(dt, "strftime"):
        changes.append((ver, dt.strftime("%Y-%m-%d"), note))
if not changes:
    raise SystemExit("2.1 费率卡 Changes 表为空，无法生成版本信息")

STATION_ALIASES = {
    "MY": ["马来"],
    "PH": ["菲律宾"],
    "SG": ["新加坡", "SG"],
    "TH": ["泰国", "TH"],
    "VN": ["越南"],
}
lastmile_stations = {}
for key, aliases in STATION_ALIASES.items():
    for ver, date, note in changes:
        if "末端" in note and "大件" not in note and any(a in note for a in aliases):
            lastmile_stations[key] = dict(ver=ver, date=date, note=note)
            break
    else:
        lastmile_stations[key] = dict(ver="", date="", note="Changes 表未找到末端变更")

file_ver, file_date, file_note = changes[0]
lastmile_meta = dict(
    file=dict(ver=file_ver, date=file_date, note=file_note),
    stations=lastmile_stations,
)
lastmile_short = "末端 " + " / ".join(f"{k} {v['date'][:7]}" for k, v in lastmile_stations.items())
lastmile_full = f"2.1 LGS 费率卡 {file_ver}（{file_date}，{file_note}）；{lastmile_short}"

sources = read_sources(SOURCE_FILE)
print("数据来源链接:", len(sources), [s["name"] for s in sources])
fee_source = next((s for s in sources if "收费" in s["name"]), None)
fee_url = fee_source["url"] if fee_source else ""

data = dict(
    meta=dict(
        built="2026-12-02",
        rateCard=os.path.basename(GP_CARD) + "（最新价卡，5 站当地币）",
        intlUpdated=gp_updated,
        lastmile=lastmile_full,
        lastmileShort=lastmile_short,
        lastmileMeta=lastmile_meta,
        sources=sources,
        # 扣点只认官方收费标准页；官方计算器 26.4.23 不再作为扣点依据。
        feeSheet="官方《跨境卖家收费标准（佣金及活动服务费）》（扣点以该页为准）",
        feeUpdated="2026-08-17",
        feeUpdatedLabel="官方费率生效",
        feeSource=fee_url,
        tariff="4.4 马来/泰国类目及税率对照表 + 4.1 越南类目及税率对照表",
        tariffMeta=dict(
            myTh=os.path.basename(TARIFF_MY_TH),
            vn=os.path.basename(TARIFF_VN),
            vnUpdated=vn_updated,
            vnHvgOnly=True,
        ),
        fx="新浪财经 2026-12-01 中间价",
        order=["MY", "SG", "TH", "VN", "PH"],
    ),
    countries=countries,
    freight=gp,
    lastmile={k: {"zones": [n for n, _ in v] , "tables": [c for _, c in v]} for k, v in lastmile.items()},
    cats=cats,
)

with open(OUT, "w", encoding="utf-8") as f:
    json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

print("GP 国际段:", {k: (len(v), v[0] if v else None, v[-1] if v else None) for k, v in gp.items()})
print("末端区域数:", {k: (len(v), [n for n, _ in v][:4]) for k, v in lastmile.items()})
print("默认区域:", {k: (v["zone"], lastmile[k][v["zone"]][0]) for k, v in countries.items()})
print("类目:", {k: len(v) for k, v in cats.items()})
print("written", OUT, round(os.path.getsize(OUT) / 1024 / 1024, 2), "MB")
