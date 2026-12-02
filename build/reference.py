# -*- coding: utf-8 -*-
"""Independent Python implementation of the pricing model + test vectors. v3"""
import json
import math
import os
import random

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = json.load(open(os.path.join(ROOT, "build", "calc_data.json"), encoding="utf-8"))
OUT = os.path.join(ROOT, "build", "vectors.json")


def r6(v):
    return round(v, 6)


def ceil_to(v, step):
    return r6(math.ceil(v / step - 1e-9) * step)


def pick(table, weight):
    w = max(float(weight), table[0][0])
    for ww, vv in table:
        if ww + 1e-9 >= w:
            return vv, ww, table[-1][0], False
    return table[-1][1], table[-1][0], table[-1][0], True


def tax_share(rate_pct):
    r = (float(rate_pct) or 0) / 100.0
    return r / (1 + r)


def prep(key, opt):
    c = DATA["countries"][key]
    fx = float(opt.get("fx", {}).get(key) or 0) or c["fx"]

    def num(name, dflt):
        m = opt.get(name, {})
        v = m.get(key)
        return dflt if v is None or v == "" else float(v)

    comm_dflt = c.get("commMall") if (opt.get("mall") in (True, "mall") and c.get("commMall") is not None) else c["comm"]
    comm_net = num("comm", comm_dflt)
    tsf_net = num("tsf", c["tsf"])
    pay_net = num("pay", c["pay"])
    fsm_net = num("fsm", c.get("fsm") or 0)
    coin_net = num("coin", c.get("coin") or 0)
    coupon_net = num("coupon", c.get("coupon") or 0)
    fsm_cap = num("fsmCap", c.get("fsmCap") or 0)
    coupon_cap = num("couponCap", c.get("couponCap") or 0)
    ord_fee = num("ordFee", c.get("ordFee") or 0)
    vat = num("vat", c.get("vat") or 0)
    comm, pay, tsf = comm_net * (1 + vat), pay_net * (1 + vat), tsf_net * (1 + vat)
    fsm, coin, coupon = fsm_net * (1 + vat), coin_net * (1 + vat), coupon_net * (1 + vat)
    act = fsm + coin + coupon
    intl, intl_grid, intl_max, intl_of = pick(DATA["freight"][key], opt["weight"])
    zone = opt.get("zone", {}).get(key)
    zone = c["zone"] if zone is None else int(zone)
    last, last_grid, last_max, last_of = pick(DATA["lastmile"][key]["tables"][zone], opt["weight"])
    cat = opt.get("catRate", {}).get(key)
    cat = float(cat) if cat is not None and cat != "" else None
    cat_vat = opt.get("catVat", {}).get(key)
    cat_vat = float(cat_vat) if cat_vat is not None and cat_vat != "" else None
    low_rate = num("lowTax", c["lowTax"])
    if key == "VN" and cat_vat and cat_vat > 0:
        cat_vat_base = cat_vat / 100.0 if cat_vat > 1 else cat_vat
        low_rate = cat_vat_base / (1 + cat_vat_base) * 100
    low_eff = low_rate / 100.0
    if c.get("taxMode") == "sg" and low_eff > 0:
        low_eff = low_eff / (1 + low_eff)
    th = opt.get("threshold", {}).get(key)
    th = c["threshold"] if th is None or th == "" else (None if th == "" else float(th))
    buyer_ship = (opt.get("shipMode") or "buyer") == "buyer"
    return dict(c=c, fx=fx, comm=comm, tsf=tsf, pay=pay, act=act, vat=vat,
                fsm=fsm, coin=coin, coupon=coupon, fsm_cap=fsm_cap, coupon_cap=coupon_cap,
                ord_fee=ord_fee,
                comm_net=comm_net, pay_net=pay_net, tsf_net=tsf_net, act_net=fsm_net + coin_net + coupon_net,
                intl=intl, intl_grid=intl_grid,
                intl_max=intl_max, intl_of=intl_of, last=last, last_grid=last_grid,
                last_max=last_max, last_of=last_of, zone=zone, cat=cat, low_eff=low_eff,
                th=th, buyer_ship=buyer_ship, sg_tax=(c.get("taxMode") == "sg"),
                fees=comm + pay + tsf + act)


def act_parts(p, price):
    f = price * p["fsm"]
    cn = price * p["coin"]
    cp = price * p["coupon"]
    if p["fsm_cap"] > 0:
        f = min(f, p["fsm_cap"])
    if p["coupon_cap"] > 0:
        cp = min(cp, p["coupon_cap"])
    return f + cn + cp


def tax_of(price, p, ship):
    """新加坡：低价值按 CIF（售价+买家运费）计，高价值只按售价；其它国家按起征点切高低。"""
    if p.get("sg_tax"):
        in_low = p["th"] is None or price + ship <= p["th"] + 1e-9
        base = price + ship if in_low else price
        return base * p["low_eff"], p["low_eff"] * 100, "low"
    cat, th, low_eff = p["cat"], p["th"], p["low_eff"]
    use_cat = cat is not None and (th is None or price > th + 1e-9)
    if use_cat:
        return price * tax_share(cat), cat, "cat"
    return price * low_eff, low_eff * 100, "low"


def compute_one(key, opt):
    p = prep(key, opt)
    c = p["c"]
    fx = p["fx"]
    fees = p["fees"]
    cost_l = (float(opt.get("costCNY") or 0)) / fx
    mode = opt.get("profitMode")
    pv = float(opt.get("profitValue") or 0)
    margin = pv / 100 if mode == "margin" else 0.0
    if mode == "fixed":
        profit_l = pv / fx
    elif mode == "markup":
        profit_l = pv / 100 * cost_l
    else:
        profit_l = 0.0

    buyer_fee = p["last"] if p["buyer_ship"] else 0.0
    if p["buyer_ship"] and opt.get("buyerFeeZero"):
        buyer_fee = 0.0
    last_term = p["last"] - buyer_fee * (1 - p["pay"])
    base = cost_l + p["intl"] + last_term + p["ord_fee"] + profit_l

    d_low = 1 - fees - p["low_eff"] - margin
    d_cat = 1 - fees - tax_share(p["cat"]) - margin if p["cat"] is not None else None
    if d_low <= 0.002 or (p["cat"] is not None and p["th"] is None and d_cat <= 0.002):
        return dict(key=key, ok=False, error="no-solution")

    if p.get("sg_tax"):
        p_low = (base + buyer_fee * p["low_eff"]) / d_low
        if p_low > 0 and (p["th"] is None or p_low + buyer_fee <= p["th"] + 1e-9):
            price = ceil_to(p_low, c["step"])
        else:
            price = ceil_to(base / d_low, c["step"])
        regime = "low"
    elif p["cat"] is not None and p["th"] is None:
        price = ceil_to(base / d_cat, c["step"])
        regime = "cat"
    else:
        price = ceil_to(base / d_low, c["step"])
        regime = "low"
        if p["cat"] is not None and p["th"] is not None and price > p["th"] + 1e-9:
            price = ceil_to(max(base / d_cat, p["th"]), c["step"])
            # 起征点本身算低价值（文档 ≤），高价值解必须严格越过
            if price <= p["th"] + 1e-9:
                price = ceil_to(p["th"] + c["step"], c["step"])
            regime = "cat"

    if regime == "cat" and d_cat is not None and d_cat <= 0.002:
        return dict(key=key, ok=False, error="no-solution")

    # 活动费有封顶时，售价与净利不再成线性关系，二分校准
    if p["fsm_cap"] > 0 or p["coupon_cap"] > 0:
        was_cat = regime == "cat"
        def surplus(P):
            tax2 = tax_of(P, p, buyer_fee)[0]
            a2 = act_parts(p, P)
            n = (P + buyer_fee - P * p["comm"] - (P + buyer_fee) * p["pay"] - P * p["tsf"]
                 - a2 - tax2 - p["intl"] - p["last"] - cost_l - p["ord_fee"])
            return n - (margin * P if margin > 0 else profit_l)
        if surplus(price) > 1e-9:
            lo, hi = 0.0, price
            for _ in range(80):
                mid = (lo + hi) / 2
                if surplus(mid) < 0:
                    lo = mid
                else:
                    hi = mid
            price = ceil_to(hi, c["step"])
            regime = tax_of(price, p, buyer_fee)[2]
            # 起征点卡住时二分可能落回低价值档，高价值解至少要越过起征点
            if was_cat and p["th"] is not None and price <= p["th"] + 1e-9:
                price = ceil_to(p["th"] + c["step"], c["step"])
                regime = "cat"

    tax, rate, kind = tax_of(price, p, buyer_fee)
    comm_amt = price * p["comm"]
    pay_amt = (price + buyer_fee) * p["pay"]
    tsf_amt = price * p["tsf"]
    act_amt = act_parts(p, price)
    net = (price + buyer_fee - comm_amt - pay_amt - tsf_amt - act_amt - tax
           - p["intl"] - p["last"] - cost_l - p["ord_fee"])
    return dict(key=key, ok=True, price=price, rate=rate, kind=kind, tax=r6(tax),
                intl=p["intl"], last=p["last"], freight=p["intl"] + p["last"], ordFee=p["ord_fee"],
                cost=r6(cost_l), net=r6(net), netPct=net / price,
                regime=regime, noCat=(p["cat"] is None and (c.get("forceCat") or (p["th"] is not None and price > p["th"] + 1e-9))),
                fx=fx, margin=margin, buyerFee=buyer_fee, act=r6(act_amt),
                fees=r6(comm_amt + pay_amt + tsf_amt + act_amt))


def net_at(key, opt, price):
    p = prep(key, opt)
    c = p["c"]
    fx = p["fx"]
    cost_l = (float(opt.get("costCNY") or 0)) / fx
    buyer_fee = p["last"] if p["buyer_ship"] else 0.0
    if p["buyer_ship"] and opt.get("buyerFeeZero"):
        buyer_fee = 0.0
    tax, rate, kind = tax_of(price, p, buyer_fee)
    comm_amt = price * p["comm"]
    pay_amt = (price + buyer_fee) * p["pay"]
    tsf_amt = price * p["tsf"]
    act_amt = act_parts(p, price)
    net = (price + buyer_fee - comm_amt - pay_amt - tsf_amt - act_amt - tax
           - p["intl"] - p["last"] - cost_l - p["ord_fee"])
    return dict(key=key, ok=True, price=price, tax=r6(tax), rate=rate, kind=kind, ordFee=p["ord_fee"],
                net=r6(net), netPct=net / price, buyerFee=buyer_fee, fx=fx, act=r6(act_amt),
                noCat=(p["cat"] is None and (c.get("forceCat") or (p["th"] is not None and price > p["th"] + 1e-9))))


def build_vectors(n=150, seed=7):
    rnd = random.Random(seed)
    vecs = []
    for _ in range(n):
        w = rnd.choice([0.01, 0.05, 0.1, 0.3, 0.5, 0.8, 1, 1.5, 2, 3, 3.5, 5, 8, 12, 20])
        cost = rnd.choice([5, 12.5, 30, 55, 88, 120, 155, 260, 500])
        pm = rnd.choice(["margin", "margin", "fixed", "markup"])
        pv = rnd.choice([8, 10, 15, 20, 25, 30, 40]) if pm == "margin" else (
            rnd.choice([5, 10, 20, 35, 50, 70, 80]) if pm == "fixed" else rnd.choice([20, 30, 50, 80, 100]))
        cat, comm, tsf, zone, low, th = {}, {}, {}, {}, {}, {}
        fsm, coin, coupon, fcap, ccap, vat = {}, {}, {}, {}, {}, {}
        for k in ("MY", "TH", "VN"):
            r = rnd.random()
            cat[k] = None if r < 0.15 else rnd.choice([0, 5, 7, 9, 10, 15.5, 17.7, 26.5, 28.4, 32, 37.5, 43, 48.5])
        for k in DATA["meta"]["order"]:
            if rnd.random() < 0.5:
                comm[k] = round(rnd.uniform(0.03, 0.20), 4)
            if rnd.random() < 0.5:
                tsf[k] = round(rnd.choice([0, 0, 0.02, 0.04, 0.05]), 4)
            if rnd.random() < 0.3:
                fsm[k] = round(rnd.choice([0, 0, 0.02, 0.029, 0.0428]), 4)
            if rnd.random() < 0.3:
                coin[k] = round(rnd.choice([0, 0, 0.02, 0.0214, 0.03, 0.0324]), 4)
            if rnd.random() < 0.3:
                coupon[k] = round(rnd.choice([0, 0, 0.029, 0.04, 0.0535]), 4)
            if rnd.random() < 0.2:
                fcap[k] = rnd.choice([0, 0, 20, 50, 80])
            if rnd.random() < 0.2:
                ccap[k] = rnd.choice([0, 0, 20, 50, 80])
            if rnd.random() < 0.3:
                vat[k] = rnd.choice([0, 0.07, 0.08, 0.12])
            if rnd.random() < 0.4:
                zone[k] = rnd.randrange(len(DATA["lastmile"][k]["tables"]))
            if rnd.random() < 0.25:
                low[k] = rnd.choice([0, 0, 5, 6.54, 7.4, 9, 9.09, 12])
            if rnd.random() < 0.25:
                th[k] = rnd.choice([1, 100, 400, 500, 1500, 1000000])
        vecs.append(dict(opt=dict(
            weight=w, costCNY=cost, profitMode=pm, profitValue=pv,
            discountPct=rnd.choice([0, 30, 40]), shipMode=rnd.choice(["buyer", "seller"]),
            fx={}, catRate=cat, comm=comm, tsf=tsf, vat=vat,
            fsm=fsm, coin=coin, coupon=coupon, fsmCap=fcap, couponCap=ccap,
            zone=zone, lowTax=low, threshold=th), res={}))
    for w, cost, pv in ((0.5, 60, 0), (1, 100, 0), (2, 150, 10)):
        for cat in ({}, {"MY": 0, "TH": 0, "VN": 0}):
            for sm in ("buyer", "seller"):
                vecs.append(dict(opt=dict(weight=w, costCNY=cost, profitMode="fixed", profitValue=pv,
                                          discountPct=0, shipMode=sm, fx={}, catRate=cat,
                                          comm={}, tsf={}, zone={}, lowTax={}, threshold={}), res={}))
    vecs.append(dict(opt=dict(weight=3.5, costCNY=200, profitMode="margin", profitValue=20,
                              discountPct=40, shipMode="buyer", fx={},
                              catRate={"MY": 43, "TH": 49.8, "VN": 48.5},
                              comm={}, tsf={}, zone={}, lowTax={}, threshold={}), res={}))
    # 越南低价值：同一个类目分别按 8% / 10% VAT 折算，验证 4.1 表口径
    for vat in (8, 10):
        vecs.append(dict(opt=dict(weight=1, costCNY=80, profitMode="margin", profitValue=15,
                                  discountPct=0, shipMode="buyer", fx={},
                                  catRate={"VN": 29.8}, catVat={"VN": vat},
                                  comm={}, tsf={}, zone={}, lowTax={}, threshold={}), res={}))
    return vecs


def main():
    vectors = build_vectors()
    bad = 0
    ok_cases = unsolved = 0
    for item in vectors:
        opt = item["opt"]
        for k in DATA["meta"]["order"]:
            r = compute_one(k, opt)
            item["res"][k] = r
            if not r["ok"]:
                unsolved += 1
                continue
            ok_cases += 1
            price = r["price"]
            margin = opt["profitValue"] / 100 if opt["profitMode"] == "margin" else 0
            if opt["profitMode"] == "fixed":
                target = opt["profitValue"] / r["fx"]
            elif opt["profitMode"] == "markup":
                target = opt["profitValue"] / 100 * r["cost"]
            else:
                target = price * margin
            tol = max(0.02, abs(target) * 0.001)
            if r["net"] < target - tol:
                bad += 1
                print("forward self-check failed", k, r["net"], target, json.dumps(opt, ensure_ascii=False))
    json.dump(vectors, open(OUT, "w", encoding="utf-8"), ensure_ascii=False)
    print("forward self-check bad:", bad, " ok-cases:", ok_cases, " unsolved:", unsolved)
    print("vectors:", len(vectors), "->", OUT)

    demo = dict(weight=3.5, costCNY=155, profitMode="fixed", profitValue=70, discountPct=40,
                shipMode="buyer", fx={}, catRate={"TH": 28.4}, comm={"TH": 0.15},
                tsf={}, fsm={}, coin={}, coupon={}, zone={"TH": 1}, lowTax={}, threshold={})
    r = compute_one("TH", demo)
    print("TH demo:", {k: round(v, 2) if isinstance(v, float) else v for k, v in r.items()
                       if k in ("price", "intl", "last", "fees", "tax", "net", "netPct", "regime")})
    n = net_at("TH", demo, 2410.27)
    print("TH @2410.27 net:", round(n["net"], 2), "THB")


if __name__ == "__main__":
    main()
