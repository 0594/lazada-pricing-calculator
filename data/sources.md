# 数据来源与版本

本仓库不转发 Lazada 官方原始 xlsx 文件，只保留官方入口、版本信息和派生计算数据。

> 官方资料可能受 Lazada 使用条款约束。需要原始表格时，请通过下列官方入口自行下载。

## 来源清单

| 数据 | 版本/日期 | 官方入口 | 本地文件 SHA256（仅登记，不公开文件） |
| --- | --- | --- | --- |
| LGS 费率卡（末端） | 2026-12-04 | https://university.lazada.com/course/detail?id=1125&sid=7933&type=series | `2d0a288036ade7acfdf53d71c5cf912c61e89a3bacbc6dc3b810f7aa6fd873c0` |
| 马来 / 泰国类目及税率对照表 | 2026-12-25（V11.0） | https://education.lazada.com/course/detail?id=1125&sid=10657&type=series | `6a3fb56c99d86324308a3d116e783583a19cdd0068a1f46cb82404fe9dd4b9cc` |
| 越南类目及税率对照表 | 2026-08-13 | https://university.lazada.com/course/learn?id=9619&type=article | `458bf7f7fc7ae7e8235e7135af1b108c6f997b5cc2ae5c91c5851038c218ae3f` |
| Global Plus 价卡 | 2026-11-20 | https://university.lazada.com/course/detail?id=13723&sid=41880&type=series | `fc1103659504825d7ee6fe2fc22b50378453c06876fd336d7f954696a3251216` |
| 跨境卖家收费标准 | 2026-08-17 费率 | https://university.lazada.com/course/learn?id=45186 | 以官方页面为准 |
| 商品定价指南 | 持续更新 | https://university.lazada.com/course/learn?id=47087&type=lms | 以官方页面为准 |

## 派生数据

`build/calc_data.json` 由 `build/build_data.py` 从上述本地 xlsx 解析生成，供 `build/assemble.py` 嵌入 `index.html`。

派生数据包含：

- 五站费率卡与末端运费
- 类目税率
- Global Plus 国际段价卡
- 来源名称、版本日期等元信息

原始 xlsx 的版本、修改时间和哈希记录在本文件；更新数据时，替换本地 `数据来源/` 下的官方文件并重新运行构建脚本。

## 口径

- 费率按含 VAT 口径换算
- 仅覆盖跨境直邮 LGS，20kg 以内
- 进口税区分低价值/高价值门槛
- 具体公式和站点规则以页面内「口径与数据说明」及官方页面为准
