/*
 * Lazada 跨境定价核心算法 v3
 * 反向：成本 + 国际运费(Global Plus) + 目标利润 -> 建议售价
 * 正向：售价 -> 佣金 / 支付 / 技术服务费 / 关税 / 运费 -> 净利
 *
 * 口径（对齐后台账单）：
 * - 佣金、技术服务费按售价计提；支付手续费按「售价 + 买家实付运费」计提
 * - 关税价内：类目税率 r -> 税额 = 售价 / (1+r) * r
 * - 低价值税 LVG：官方《费用扣点》给的已是占售价比例，税额 = 售价 × 税率
 * - 高价值包裹关税征收点 threshold：售价低于它只收低价值税
 * - shipMode: "buyer"（默认，末端运费转嫁买家）/ "seller"（卖家包邮）
 * - 仅按 LGS 跨境（中心仓）计，关税照收；3PF/FBL 本地仓不在本表范围
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.LazadaCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  var DATA = null;

  function setData(d) { DATA = d; }
  function getData() { return DATA; }

  function r6(v) { return Math.round(v * 1e6) / 1e6; }

  function ceilTo(v, step) {
    return r6(Math.ceil(v / step - 1e-9) * step);
  }

  /* 取 >= 重量的最小档位 */
  function pick(table, weight) {
    if (!table || !table.length) return null;
    var w = Math.max(Number(weight) || 0, table[0][0]);
    for (var i = 0; i < table.length; i++) {
      if (table[i][0] + 1e-9 >= w) {
        return { rate: table[i][1], grid: table[i][0], max: table[table.length - 1][0], overflow: false };
      }
    }
    var last = table[table.length - 1];
    return { rate: last[1], grid: last[0], max: last[0], overflow: true };
  }

  function intlOf(country, weight) {
    return pick(DATA.freight[country], weight);
  }

  function lastMileOf(country, weight, zone) {
    var lm = DATA.lastmile[country];
    if (!lm) return { rate: 0, grid: 0, max: 0, overflow: false, zone: "" };
    var zi = Number(zone);
    if (!(zi >= 0 && zi < lm.tables.length)) zi = 0;
    var r = pick(lm.tables[zi], weight);
    r.zone = lm.zones[zi];
    return r;
  }

  /* 类目税率（名义、价内）占售价比 */
  function taxShare(ratePct) {
    var r = (Number(ratePct) || 0) / 100;
    return r / (1 + r);
  }

  function prep(key, opt) {
    var c = DATA.countries[key];
    var fx = opt.fx && Number(opt.fx[key]) > 0 ? Number(opt.fx[key]) : c.fx;
    function rateOf(name, dflt) {
      var m = opt[name];
      if (m && m[key] != null && m[key] !== "" && isFinite(Number(m[key]))) return Number(m[key]);
      return dflt;
    }
    var vat = rateOf("vat", c.vat != null ? c.vat : 0) || 0;
    /* 输入的都是「不含税」费率，含税 = 不含税 × (1 + VAT) */
    /* 佣金分 Mall / 非 Mall 两档（含 VAT 值），页面没显式传 comm 时按 opt.mall 取默认 */
    var commDflt = ((opt.mall === true || opt.mall === "mall") && c.commMall != null) ? c.commMall : c.comm;
    var commNet = rateOf("comm", commDflt);
    var payNet = rateOf("pay", c.pay);
    var tsfNet = rateOf("tsf", c.tsf);
    var fsmNet = rateOf("fsm", c.fsm != null ? c.fsm : 0);
    var coinNet = rateOf("coin", c.coin != null ? c.coin : 0);
    var couponNet = rateOf("coupon", c.coupon != null ? c.coupon : 0);
    var comm = commNet * (1 + vat);
    var pay = payNet * (1 + vat);
    var tsf = tsfNet * (1 + vat);
    var fsm = fsmNet * (1 + vat);
    var coin = coinNet * (1 + vat);
    var coupon = couponNet * (1 + vat);
    var act = fsm + coin + coupon;
    /* FSM / 活动券 的每单封顶（当地货币，0 = 不封顶） */
    var fsmCap = rateOf("fsmCap", c.fsmCap != null ? c.fsmCap : 0) || 0;
    var couponCap = rateOf("couponCap", c.couponCap != null ? c.couponCap : 0) || 0;
    /* 订单处理费：每单固定金额（当地货币，含 VAT），不是比例 */
    var ordFee = rateOf("ordFee", c.ordFee != null ? c.ordFee : 0) || 0;
    var intl = intlOf(key, opt.weight);
    var last = lastMileOf(key, opt.weight, rateOf("zone", c.zone));
    var catRate = opt.catRate && opt.catRate[key] != null && opt.catRate[key] !== ""
      ? Number(opt.catRate[key]) : null;
    var catVat = opt.catVat && opt.catVat[key] != null && opt.catVat[key] !== ""
      ? Number(opt.catVat[key]) : null;
    /* 低价值税率：MY/TH/VN/PH 存的是「占计税价」的等效税率；
     * SG 存的是 GST 税率本身（9），价内税折算成 9/109。
     * 越南 4.1 表低价值 VAT 分 8% / 10%，选了类目就按类目 VAT 折算；
     * 没选类目仍用国家级兜底 9.0909（10% 价内税）。 */
    var lowRate = rateOf("lowTax", c.lowTax) || 0;
    var catVatBase = catVat > 1 ? catVat / 100 : catVat;
    if (key === "VN" && catVatBase > 0) lowRate = catVatBase / (1 + catVatBase) * 100;
    var lowEff = lowRate / 100;
    if (c.taxMode === "sg" && lowEff > 0) lowEff = lowEff / (1 + lowEff);
    var th = opt.threshold && opt.threshold[key] != null && opt.threshold[key] !== ""
      ? Number(opt.threshold[key]) : c.threshold;
    var buyerShip = (opt.shipMode || "buyer") === "buyer";
    return {
      c: c, fx: fx, vat: vat,
      comm: comm, pay: pay, tsf: tsf, act: act,
      fsm: fsm, coin: coin, coupon: coupon, fsmCap: fsmCap, couponCap: couponCap, ordFee: ordFee,
      commNet: commNet, payNet: payNet, tsfNet: tsfNet,
      fsmNet: fsmNet, coinNet: coinNet, couponNet: couponNet, actNet: fsmNet + coinNet + couponNet,
      intl: intl, last: last,
      catRate: catRate, lowEff: lowEff, th: th, buyerShip: buyerShip,
      sgTax: c.taxMode === "sg",
      fees: comm + pay + tsf + act
    };
  }

  /* 活动服务费三项：FSM 与活动券带每单封顶，金币按比例 */
  function actParts(p, P) {
    var f = P * p.fsm, cn = P * p.coin, cp = P * p.coupon;
    if (p.fsmCap > 0) f = Math.min(f, p.fsmCap);
    if (p.couponCap > 0) cp = Math.min(cp, p.couponCap);
    return { fsm: f, coin: cn, coupon: cp, total: f + cn + cp };
  }

  /* 买家实付运费：默认等于末端运费（转嫁），可传入实单金额覆盖；
   * buyerFeeZero = true（货款→费用对账模式）时，默认按 0 计——账单有 +运费 才填。 */
  function buyerFeeOf(p, key, opt) {
    if (!p.buyerShip) return 0;
    var b = opt && opt.buyerFee ? opt.buyerFee[key] : null;
    if (b != null && b !== "" && isFinite(Number(b)) && Number(b) >= 0) return Number(b);
    if (opt && opt.buyerFeeZero) return 0;
    return p.last.rate;
  }

  /* 税额：售价 P、买家实付运费 ship -> { amt, label, kind }
   * 新加坡单独一套：低价值按 CIF（售价+买家运费）计税，高价值只按售价；
   * 其它国家：售价低于起征点按低价值税率，达到起征点按类目高价值税率。 */
  function taxOf(P, p, ship) {
    if (p.sgTax) {
      var inLow = p.th == null || P + ship <= p.th + 1e-9;
      var b = inLow ? P + ship : P;
      return { amt: b * p.lowEff, label: p.lowEff * 100, kind: "low" };
    }
    var useCat = p.catRate != null && (p.th == null || P > p.th + 1e-9);
    if (useCat) {
      return { amt: P * taxShare(p.catRate), label: p.catRate, kind: "cat" };
    }
    return { amt: P * p.lowEff, label: p.lowEff * 100, kind: "low" };
  }

  /**
   * opt = {
   *   weight, costCNY, profitMode:'margin'|'fixed'|'markup', profitValue,
   *   discountPct, shipMode:'buyer'|'seller',
   *   fx:{}, catRate:{}, comm:{}, tsf:{}, pay:{}, lowTax:{}, threshold:{}, zone:{}
   * }
   */
  function computeOne(key, opt) {
    var p = prep(key, opt);
    var c = p.c, fx = p.fx, fees = p.fees, margin = 0;

    var costL = (Number(opt.costCNY) || 0) / fx;
    if (opt.profitMode === "margin") margin = (Number(opt.profitValue) || 0) / 100;
    var profitL = 0;
    if (opt.profitMode === "fixed") profitL = (Number(opt.profitValue) || 0) / fx;
    else if (opt.profitMode === "markup") profitL = ((Number(opt.profitValue) || 0) / 100) * costL;

    var buyerFee = buyerFeeOf(p, key, opt);
    /* 末端运费净成本 = 末端 - 买家付运费×(1-支付费率)；买家全额转嫁时等于 pay×末端 */
    var lastTerm = p.last.rate - buyerFee * (1 - p.pay);
    var base = costL + p.intl.rate + lastTerm + p.ordFee + profitL;

    var dLow = 1 - fees - p.lowEff - margin;
    var dCat = p.catRate != null ? 1 - fees - taxShare(p.catRate) - margin : null;
    if (dLow <= 0.002 || (p.catRate != null && p.th == null && dCat <= 0.002)) {
      return { key: key, ok: false, meta: c, error: "费率+关税+利润率已达售价 100%，无法定价" };
    }

    var price, regime;
    if (p.sgTax) {
      /* 新加坡：先按低价值（含运费计税）解，落在 400 以上就改按高价值（只按售价）解 */
      var pSgLow = (base + buyerFee * p.lowEff) / dLow;
      if (pSgLow > 0 && (p.th == null || pSgLow + buyerFee <= p.th + 1e-9)) {
        price = ceilTo(pSgLow, c.step);
      } else {
        price = ceilTo(base / dLow, c.step);
      }
      regime = "low";
    } else if (p.catRate != null && p.th == null) {
      price = ceilTo(base / dCat, c.step);
      regime = "cat";
    } else {
      price = ceilTo(base / dLow, c.step);
      regime = "low";
      if (p.catRate != null && p.th != null && price > p.th + 1e-9) {
        var pc = base / dCat;
        price = ceilTo(Math.max(pc, p.th), c.step);
        /* 起征点本身算低价值（文档 ≤），所以高价值解必须严格越过起征点 */
        if (price <= p.th + 1e-9) price = ceilTo(p.th + c.step, c.step);
        regime = "cat";
      }
    }

    if (regime === "cat" && dCat != null && dCat <= 0.002) {
      return { key: key, ok: false, meta: c, error: "费率+关税+利润率已达售价 100%，无法定价" };
    }
    /* 活动费封顶时，售价不再成线性关系，用二分把净利校准回目标 */
    if (p.fsmCap > 0 || p.couponCap > 0) {
      var wasCat = regime === "cat";
      var surplus = function (P) {
        var t2 = taxOf(P, p, buyerFee);
        var a2 = actParts(p, P).total;
        var n = P + buyerFee - P * p.comm - (P + buyerFee) * p.pay - P * p.tsf - a2 - t2.amt - p.intl.rate - p.last.rate - costL - p.ordFee;
        return n - (margin > 0 ? margin * P : profitL);
      };
      if (surplus(price) > 1e-9) {
        var lo = 0, hi = price, mid;
        for (var i = 0; i < 80; i++) {
          mid = (lo + hi) / 2;
          if (surplus(mid) < 0) lo = mid; else hi = mid;
        }
        price = ceilTo(hi, c.step);
        regime = taxOf(price, p, buyerFee).kind;
        /* 起征点卡住时二分可能落回低价值档，高价值解至少要越过起征点 */
        if (wasCat && p.th != null && price <= p.th + 1e-9) {
          price = ceilTo(p.th + c.step, c.step);
          regime = "cat";
        }
      }
    }

    var t = taxOf(price, p, buyerFee);
    var commAmt = price * p.comm;
    var payAmt = (price + buyerFee) * p.pay;
    var tsfAmt = price * p.tsf;
    var act = actParts(p, price);
    var actAmt = act.total;
    var net = price + buyerFee - commAmt - payAmt - tsfAmt - actAmt - t.amt - p.intl.rate - p.last.rate - costL - p.ordFee;

    return {
      key: key, ok: true, meta: c, fx: fx,
      price: price,
      regime: regime,
      noCat: p.catRate == null && (c.forceCat || (p.th != null && price > p.th + 1e-9)),
      listPrice: Number(opt.discountPct) > 0 ? price / (1 - Number(opt.discountPct) / 100) : null,
      priceCNY: price * fx,
      costL: costL,
      intl: p.intl.rate, intlGrid: p.intl.grid, intlMax: p.intl.max, intlOverflow: p.intl.overflow,
      last: p.last.rate, lastGrid: p.last.grid, lastMax: p.last.max, lastOverflow: p.last.overflow,
      zone: p.last.zone,
      freight: p.intl.rate + p.last.rate,
      shipMode: p.buyerShip ? "buyer" : "seller",
      buyerFee: buyerFee,
      buyerFeeAuto: !(opt && opt.buyerFee && opt.buyerFee[key] != null && opt.buyerFee[key] !== ""),
      tax: t.amt, taxRate: t.label, taxKind: t.kind,
      vat: p.vat,
      commRate: p.comm, commNetRate: p.commNet, comm: commAmt,
      payRate: p.pay, payNetRate: p.payNet, pay: payAmt,
      tsfRate: p.tsf, tsfNetRate: p.tsfNet, tsf: tsfAmt,
      actRate: p.act, actNetRate: p.actNet, act: actAmt,
      fsmRate: p.fsm, coinRate: p.coin, couponRate: p.coupon,
      fsmNetRate: p.fsmNet, coinNetRate: p.coinNet, couponNetRate: p.couponNet,
      fsmAmt: act.fsm, coinAmt: act.coin, couponAmt: act.coupon,
      fsmCap: p.fsmCap, couponCap: p.couponCap, ordFee: p.ordFee,
      fees: commAmt + payAmt + tsfAmt + actAmt,
      net: net,
      netPct: price > 0 ? net / price : 0,
      netCNY: net * fx
    };
  }

  /* 给定售价，回算净利（反向模式用） */
  function netAt(key, opt, price) {
    var p = prep(key, opt);
    var c = p.c, fx = p.fx;
    var P = Number(price);
    if (!(P > 0)) return { key: key, ok: false, meta: c, error: "售价无效" };
    var costL = (Number(opt.costCNY) || 0) / fx;
    var buyerFee = buyerFeeOf(p, key, opt);
    var t = taxOf(P, p, buyerFee);
    var commAmt = P * p.comm;
    var payAmt = (P + buyerFee) * p.pay;
    var tsfAmt = P * p.tsf;
    var act = actParts(p, P);
    var actAmt = act.total;
    var net = P + buyerFee - commAmt - payAmt - tsfAmt - actAmt - t.amt - p.intl.rate - p.last.rate - costL - p.ordFee;
    return {
      key: key, ok: true, meta: c, fx: fx, price: P,
      regime: t.kind,
      noCat: p.catRate == null && (c.forceCat || (p.th != null && P > p.th + 1e-9)),
      listPrice: Number(opt.discountPct) > 0 ? P / (1 - Number(opt.discountPct) / 100) : null,
      priceCNY: P * fx,
      costL: costL,
      intl: p.intl.rate, intlGrid: p.intl.grid, intlMax: p.intl.max, intlOverflow: p.intl.overflow,
      last: p.last.rate, lastGrid: p.last.grid, lastMax: p.last.max, lastOverflow: p.last.overflow,
      zone: p.last.zone,
      freight: p.intl.rate + p.last.rate,
      shipMode: p.buyerShip ? "buyer" : "seller",
      buyerFee: buyerFee,
      buyerFeeAuto: !(opt && opt.buyerFee && opt.buyerFee[key] != null && opt.buyerFee[key] !== ""),
      tax: t.amt, taxRate: t.label, taxKind: t.kind,
      vat: p.vat,
      commRate: p.comm, commNetRate: p.commNet, comm: commAmt,
      payRate: p.pay, payNetRate: p.payNet, pay: payAmt,
      tsfRate: p.tsf, tsfNetRate: p.tsfNet, tsf: tsfAmt,
      actRate: p.act, actNetRate: p.actNet, act: actAmt,
      fsmRate: p.fsm, coinRate: p.coin, couponRate: p.coupon,
      fsmNetRate: p.fsmNet, coinNetRate: p.coinNet, couponNetRate: p.couponNet,
      fsmAmt: act.fsm, coinAmt: act.coin, couponAmt: act.coupon,
      fsmCap: p.fsmCap, couponCap: p.couponCap, ordFee: p.ordFee,
      fees: commAmt + payAmt + tsfAmt + actAmt,
      net: net,
      netPct: P > 0 ? net / P : 0,
      netCNY: net * fx
    };
  }

  function computeAll(opt) {
    return DATA.meta.order.map(function (k) { return computeOne(k, opt); });
  }

  function searchCats(key, query, limit) {
    var list = DATA.cats[key] || [];
    var q = (query || "").trim().toLowerCase();
    var max = limit || 60;
    var out = [];
    var terms = q.split(/\s+/).filter(Boolean);
    for (var j = 0; j < list.length && out.length < max; j++) {
      var path = list[j][0].toLowerCase();
      var hit = true;
      for (var t = 0; t < terms.length; t++) {
        if (path.indexOf(terms[t]) < 0) { hit = false; break; }
      }
      if (hit) out.push(list[j]);
    }
    if (q) {
      out.sort(function (a, b) {
        return a[0].toLowerCase().indexOf(q) - b[0].toLowerCase().indexOf(q);
      });
    }
    return out;
  }

  return {
    setData: setData,
    getData: getData,
    computeOne: computeOne,
    netAt: netAt,
    computeAll: computeAll,
    searchCats: searchCats,
    intlOf: intlOf,
    lastMileOf: lastMileOf,
    taxShare: taxShare,
    ceilTo: ceilTo
  };
});
