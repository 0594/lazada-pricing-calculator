import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../src/core.js");
const root = path.resolve(import.meta.dirname, "..");
const data = JSON.parse(fs.readFileSync(path.join(root, "build", "calc_data.json"), "utf8"));
const vectors = JSON.parse(fs.readFileSync(path.join(root, "build", "vectors.json"), "utf8"));
core.setData(data);

let bad = 0, checked = 0, netChecked = 0;
for (const item of vectors) {
  const { opt, res } = item;
  for (const key of data.meta.order) {
    const py = res[key];
    const js = core.computeOne(key, opt);
    checked++;
    if (py.ok !== js.ok) { bad++; console.log("ok-flag mismatch", key, py.ok, js.ok, JSON.stringify(opt)); continue; }
    if (!py.ok) continue;
    if (Math.abs(py.price - js.price) > 1e-6) {
      bad++; console.log("price mismatch", key, py.price, js.price, JSON.stringify(opt));
    }
    if (Math.abs(py.net - js.net) > 0.02) {
      bad++; console.log("net mismatch", key, py.net, js.net, "price", py.price);
    }
    if (Math.abs(py.tax - js.tax) > 0.02) {
      bad++; console.log("tax mismatch", key, py.tax, js.tax);
    }
    if (Math.abs((py.intl + py.last) - js.freight) > 1e-6) {
      bad++; console.log("freight mismatch", key, py.intl + py.last, js.freight);
    }
    if (py.kind !== js.taxKind) {
      bad++; console.log("tax-kind mismatch", key, py.kind, js.taxKind);
    }
    // 反向：把算出来的售价回代，净利必须一致
    const rev = core.netAt(key, opt, py.price);
    netChecked++;
    if (Math.abs(rev.net - js.net) > 0.02) {
      bad++; console.log("netAt mismatch", key, rev.net, js.net, "price", py.price);
    }
  }
}
// 后台 SG 实单：货款 135.10、包邮、无买家付运费 → GST 11.16（不是 12.16）
const sgBill = core.netAt("SG", {
  weight: 3.5, costCNY: 155, profitMode: "margin", profitValue: 20, discountPct: 0,
  shipMode: "seller", fx: {}, catRate: {}, catVat: {}, comm: {}, tsf: {}, zone: {},
  lowTax: {}, threshold: {}, bfee: { SG: 0 },
}, 135.10);
if (Math.abs(sgBill.tax - 11.16) > 0.01) { bad++; console.log("SG GST mismatch", sgBill.tax); }
console.log("SG 135.10 包邮 GST:", sgBill.tax.toFixed(2));
console.log(`checked ${checked} cases + ${netChecked} netAt, mismatches: ${bad}`);

// 单调性：重量↑ 售价↑
let mono = 0;
for (const key of data.meta.order) {
  let prev = 0;
  for (let w = 0.01; w <= 20; w = Math.round((w + 0.09) * 100) / 100) {
    const r = core.computeOne(key, {
      weight: w, costCNY: 50, profitMode: "margin", profitValue: 20, discountPct: 0,
      shipMode: "buyer", fx: {}, catRate: { MY: 43, TH: 28.4, VN: 32 }, comm: {}, tsf: {}, zone: {},
    });
    if (!r.ok) continue;
    if (r.price < prev - 1e-6) { mono++; console.log("mono break", key, w, r.price, prev); }
    prev = r.price;
  }
}
console.log("monotonic violations:", mono);

const th = core.computeOne("TH", {
  weight: 3.5, costCNY: 155, profitMode: "fixed", profitValue: 70, discountPct: 40, shipMode: "buyer",
  fx: {}, catRate: { TH: 28.4 }, comm: { TH: 0.15 }, tsf: {}, fsm: {}, coin: {}, coupon: {}, zone: { TH: 1 },
});
console.log("TH case (comm 15% 不含税 + VAT7% = 16.05%, TSF 3.7383%→4.00%, 活动费取内置 TH 值):", {
  price: th.price, intl: th.intl, last: th.last, commRate: (th.commRate * 100).toFixed(2),
  payRate: (th.payRate * 100).toFixed(2), tsfRate: (th.tsfRate * 100).toFixed(2),
  actRate: (th.actRate * 100).toFixed(2),
  comm: Math.round(th.comm), pay: Math.round(th.pay),
  tsf: Math.round(th.tsf), act: Math.round(th.act), tax: Math.round(th.tax),
  net: Math.round(th.net), netCNY: Math.round(th.netCNY),
});

const thZero = core.computeOne("TH", {
  weight: 3.5, costCNY: 155, profitMode: "fixed", profitValue: 70, discountPct: 40, shipMode: "buyer",
  fx: {}, catRate: { TH: 28.4 }, comm: { TH: 0.15 }, fsm: { TH: 0 }, coin: { TH: 0 }, coupon: { TH: 0 }, zone: { TH: 1 },
});
console.log("TH 活动费清零:", {
  price: thZero.price, act: Math.round(thZero.act), net: Math.round(thZero.net), netCNY: Math.round(thZero.netCNY),
});

// 菲律宾封顶：FSM/券 各 50 比索，售价高到封顶后净利仍须等于目标
const phBig = core.computeOne("PH", {
  weight: 3.5, costCNY: 900, profitMode: "fixed", profitValue: 70, discountPct: 0, shipMode: "buyer",
  fx: {}, catRate: { PH: 10 }, comm: { PH: 0.09 }, zone: { PH: 0 },
});
console.log("PH 高价封顶:", {
  price: phBig.price, fsm: Math.round(phBig.fsmAmt), coin: Math.round(phBig.coinAmt),
  coupon: Math.round(phBig.couponAmt), act: Math.round(phBig.act), net: Math.round(phBig.net),
  netCNY: Math.round(phBig.netCNY), caps: [phBig.fsmCap, phBig.couponCap],
});
