# Lazada 跨境定价计算器

Lazada 五站（MY / SG / TH / VN / PH）跨境定价计算器，支持：

- LGS / Global Plus 费率与末端运费
- 佣金、支付手续费、技术支持费、活动服务费、进口税
- 正算售价、反算利润/售价
- 自定义费率卡、汇率、类目税率
- 单文件 HTML、Windows EXE、Excel 导出

> 本项目不是 Lazada 官方项目。费率与规则以 Lazada 官方发布资料为准，使用前请自行核对。

## 目录

```text
index.html                     Web 单文件页面
src/
  calculator.template.html     页面源模板
  core.js                      定价核心算法
  xlsx_lite.js                 Excel 读取辅助
  LazadaHost.cs                Windows EXE 本地服务
build/
  assemble.py                 生成 index.html
  build_data.py               从官方 xlsx 生成 calc_data.json
  build_exe.ps1               生成 Windows EXE
  calc_data.json              派生计算数据
data/
  sources.md                  官方来源与版本登记
functions/
  _middleware.js              Cloudflare Pages 登录中间件
docs/screenshots/             成品截图
```

当前 `index.html` 和 EXE 共用同一套页面源；构建时分别生成 Web 页面和 EXE 内嵌页面。`functions/_middleware.js` 只在 Cloudflare Pages 上生效，不会进入 EXE。

## 本地运行

### Web

直接双击打开 `index.html`，或在本目录启动任意静态文件服务器。

Web 版参数保存在当前浏览器 `localStorage`，换电脑或清缓存后不会自动同步；可用页面内的导出/导入 JSON 备份。

Web 下载的类目模板按 `Full Category Name`、`Level 1`–`Level 6`、关税、VAT/SST、Nett 综合税率分层导出；税率单元格使用百分比格式。导入时可识别层级列、完整类目名，以及小数或百分数格式的税率。

### Windows EXE

双击 `Lazada定价计算器V22.exe`。EXE 会在本机启动一个本地 HTTP 服务，并把参数保存到程序同目录的 `config.json`，适合离线或局域网长期使用。

## 构建

```powershell
# 生成 index.html
python build\assemble.py

# 从官方 xlsx 重新生成 calc_data.json（需要本地 数据来源 目录）
python build\build_data.py

# 生成 EXE（需要 Windows .NET Framework csc）
powershell -ExecutionPolicy Bypass -File build\build_exe.ps1
```

## Cloudflare Pages 手工部署

新版 Web 使用 Cloudflare Pages 静态页 + Pages Functions 中间件做密码门。不要用 Cloudflare 控制台的拖拽上传部署 `functions/`：**拖拽上传不会编译 `functions` 目录，必须用 Wrangler 或 Git 集成。**

文档中的 `lzd.example.com` 是域名占位，`lzd-calc` 是示例 Pages 项目名，部署时换成自己的域名和项目名。真实生产域名不要写进公开 README。

官方说明：<https://developers.cloudflare.com/pages/get-started/direct-upload/>

### 1. 准备部署目录

部署目录只放最终静态页和 `functions/`，不要把整个仓库、原始 xlsx、`config.json` 或 EXE 传上去。

```text
build/pages_deploy/
  index.html
  functions/
    _middleware.js
```

在仓库根目录执行：

```powershell
python build\assemble.py
New-Item -ItemType Directory -Force build\pages_deploy\functions | Out-Null
Copy-Item index.html build\pages_deploy\index.html -Force
Copy-Item functions\_middleware.js build\pages_deploy\functions\_middleware.js -Force
```

### 2. 设置环境变量

在 Cloudflare 控制台进入：

```text
Workers & Pages → lzd-calc → Settings → Variables and Secrets
```

Production（建议 Preview 也加）添加为 **Secret**：

```text
APP_PASSWORD   登录密码，自己设置一个强密码
AUTH_SECRET    随机签名密钥，至少 32 字节，建议 64 位十六进制
```

生成 `AUTH_SECRET`：

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

不要把密码或密钥写进 `_middleware.js`、`wrangler.toml` 或 GitHub。`wrangler.toml` 里的 `[vars]` 是明文。

本地开发时，在部署目录放 `.dev.vars`（不要提交）：

```text
APP_PASSWORD=<本地测试密码>
AUTH_SECRET=<本地测试密钥>
```

### 3. 用 Wrangler 部署

首次登录：

```powershell
npx --yes wrangler@latest login
```

如果项目还没创建：

```powershell
npx --yes wrangler@latest pages project create lzd-calc --production-branch main
```

从部署目录上传：

```powershell
Set-Location build\pages_deploy
npx --yes wrangler@latest pages deploy . --project-name lzd-calc --branch main --commit-dirty=true
Set-Location ..\..
```

部署成功后会得到一个 `<project-name>.pages.dev` 地址。生产环境中间件会拦截所有 `*.pages.dev` 默认域名，返回 404；生产验证请使用自定义域名 `lzd.example.com`。如果确实要用 Pages 默认域名做临时测试，需要先临时放行 Host 拦截。

本地预览：

```powershell
Set-Location build\pages_deploy
npx --yes wrangler@latest pages dev . --compatibility-date=2026-12-01
```

### 4. 绑定自定义域名

Cloudflare 控制台：

```text
Workers & Pages → lzd-calc → Custom domains → Set up a custom domain
```

填写：

```text
lzd.example.com
```

如果 `example.com` 的 DNS 也在同一个 Cloudflare 账号，控制台会自动创建 CNAME；否则手动添加：

```text
类型：CNAME
名称：lzd
内容：<project-name>.pages.dev
代理：开启
```

等待状态变为 `Active`。访问 `http://lzd.example.com/` 应自动 301 到 HTTPS。

默认 Pages 域名由 `_middleware.js` 统一拦截：`<project-name>.pages.dev` 及所有部署子域返回 404，只保留自定义域名入口。代码不写死实际项目名，公开仓库里不需要出现真实 Pages 域名。

### 5. 关闭旧 Cloudflare Access

新版由 `_middleware.js` 负责登录。如果 Zero Trust 里还保留旧的 Lazada Access 应用，它会先弹邮箱验证，轮不到中间件。

处理方式：

```text
Zero Trust → Access controls → Applications
→ Lazada Pricing Calculator
→ 删除应用，或至少从 destinations 移除 lzd.example.com
```

`mailfree` 等其他 Access 应用不受影响。

### 6. 验证

```powershell
# 未登录应返回登录页或 302，不应直接返回计算器
curl.exe -I https://lzd.example.com/

# 确认 HTTPS
curl.exe -I http://lzd.example.com/
```

然后在浏览器中：

1. 打开 `https://lzd.example.com/`
2. 输入 `APP_PASSWORD`
3. 确认登录后可以正常计算
4. 关闭浏览器再打开，确认 30 天内不需要重复登录
5. 打开 `https://lzd.example.com/logout`（页面没有单独的退出按钮），确认 Cookie 被清除

## 修改生产密码 / 签名密钥

生产环境对 `/login` 的 POST 请求使用 Cloudflare WAF 速率限制（按 IP），阈值和封禁时长在控制台查看：

```text
Security → WAF → Rate limiting rules
```

进入密码设置：

```text
Cloudflare Dashboard
→ Workers & Pages
→ lzd-calc
→ Settings
→ Variables and Secrets
→ Production
```

- 只改登录密码：编辑 `APP_PASSWORD`，保存后重新部署一次（Deploy latest / 重新上传）。
- 改 `AUTH_SECRET`：会让所有现有登录 Cookie 失效，所有人需要重新输入密码。改完同样要重新部署。
- 不要把密码或密钥写进仓库、`wrangler.toml` 或 `_middleware.js`。

## GitHub Releases 与 EXE 下载

EXE 不提交到 git 历史，放在 GitHub Releases 的附件中。网页当前使用：

```text
https://github.com/0594/lazada-pricing-calculator/releases/latest/download/LazadaPricingCalculator.exe
```

因此每个 Release 都必须挂一个同名的 `LazadaPricingCalculator.exe`；不要发布不带 EXE 的 Web-only Release 作为 latest，否则下载链接会 404。若想完全避免这个约束，可改用固定标签链接：

```text
https://github.com/0594/lazada-pricing-calculator/releases/download/desktop-v22/LazadaPricingCalculator.exe
```

## 数据来源

官方费率卡、类目税率表等原始 xlsx 不提交到公开仓库；仓库保留官方来源链接、版本日期、文件哈希和派生数据。详见 `data/sources.md`。

## 安全说明

- 仓库不提交 `APP_PASSWORD`、`AUTH_SECRET`、Cloudflare API Token、`config.json`、`.dev.vars`、生产凭据文件
- 不提交 `数据来源/`、`后台订单/`、`*.xlsx`、EXE 和本地部署暂存目录；原始官方文件只在本地使用
- 公开仓意味着代码本身可见；密码门只保护线上域名，不能阻止别人自行部署代码
- 生产已对 `/login` 配置 Cloudflare WAF 速率限制，并使用强随机密码
- 退出登录直接访问 `/logout`，没有单独的页面按钮
