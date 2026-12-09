# ModelLens 公开模型检测平台

访客在浏览器里填写模型 API 地址，选择检测项，查看预计 token 和费用，再发起检测。报告按检测来源展示结论和原始证据，可在当前浏览器回看，也可导出为 HTML 或 JSON。

| 可以检测什么 | 内容 |
| --- | --- |
| 能力与行为 | 题库作答、提示词被改写的迹象、首个文本响应时间和总延迟 |
| 缓存命中 | 比较原样、改头、改尾三种情况下的命中率 |
| 模型指纹检测 | Dubias/Fingerpoint 和 ModelTrace 分别使用自己的指纹库，在浏览器中评分。站主可以分别开放这两项 |
| 第三方检测 | BazaarLink Probe、TestLLM 多模式、CCTest。站主可逐项开关，CCTest 默认关闭 |
| 公开题库 | [GSM8K](https://github.com/openai/grade-school-math)、[MGSM 中文](https://github.com/google-research/url-nlp/tree/main/mgsm)、[18 道推理题](cloud/banks/reasoning-18.md)、[基础推理样题](cloud/banks/starter.md)，以及站主发布的自建题库。默认从所选题库合计抽 3 题 |

**密钥和报告归访客管理。** 密钥默认只在页面内存中使用，勾选「在此浏览器记住」后才保存在当前浏览器。浏览器把密钥直接发给待测模型服务，或访客逐项授权的第三方平台。接收请求的服务需要支持 HTTPS 并允许本站跨域访问。ModelLens 的 Worker 只保存站点配置和题库。

### 如何选指纹方法

| 方法 | 模型请求数 | 报告怎么看 |
| --- | --- | --- |
| Dubias/Fingerpoint | 3 轮，每轮 3 次，共 9 次 | 对照每轮排名，用第 3 轮首选候选核对所填型号。报告保留逐轮回答、完整排名和名称匹配依据 |
| ModelTrace | 3 至 6 次 | 取得 3 份有效序列后，用自己的参考库给出接受归因、拒绝归因或证据不足 |

勾选 Dubias/Fingerpoint 即执行多轮复核，token 和费用按 9 次模型请求估算。Fingerpoint 调用 Dubias 的 `lmfpd-sdk` 和 `lmfpd-data`。需要另一套指纹库的判断时，可同时勾选 ModelTrace。[Fingerpoint 参考实现](https://github.com/fjiangming/sub2api-extra/tree/main/degradation-detector)

## 1. 在 Cloudflare 发布网站

整个部署可以在浏览器里完成。首次把构建命令填进 Cloudflare 控制台，之后由 Cloudflare 安装依赖并执行命令，你的电脑无需安装 npm。

1. 打开 Cloudflare 控制台，进入 **Workers & Pages → Create application**，选择 **Workers** 的 Git 仓库导入入口，授权访问 GitHub 仓库 `fjiangming/modelLens` 或自己的副本。
2. 在构建设置中按下表填写，点击 **Deploy**。仓库已指定 Node.js 24 和 Python 3.12 的构建环境。

| 控制台字段 | 填写内容 |
| --- | --- |
| Worker 名称 | `modellens` |
| 生产分支 / 根目录 | `main` / 仓库根目录（默认） |
| Build command（构建命令） | `npm run build:production` |
| Deploy command（部署命令） | `npx wrangler deploy`（默认值） |

部署成功后，打开控制台给出的 `workers.dev` 地址，即可使用「模型检测」和「公开题库」。站点配置存储由仓库中的 Wrangler 配置自动创建。[Cloudflare 构建设置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

## 2. 开通站主后台

访客使用公开网址，站主使用独立的管理域名，例如 `admin-lens.example.com`。先在 Cloudflare 接入自己的域名，再完成以下设置。

1. 在 **Zero Trust → Access → Applications** 添加 **Self-hosted** 应用。保护整个管理主机，路径留空，添加 **Allow** 策略，只放行站主邮箱。记下团队域名和该应用的 **Application Audience (AUD)**。
2. 在 Worker 的 **Settings → Domains & Routes** 将管理主机添加为 **Custom Domain**。访客可以继续用 `workers.dev`，也可在此绑定单独的公开域名。
3. 在 Worker 的 **Settings → Variables and Secrets** 添加以下运行时变量并部署变更。

| 变量 | 示例或来源 |
| --- | --- |
| `ADMIN_HOST` | `admin-lens.example.com`，只填主机名 |
| `ACCESS_TEAM_DOMAIN` | `myteam.cloudflareaccess.com`，来自 Zero Trust |
| `ACCESS_AUD` | 第 1 步中管理应用的 AUD |
| `ADMIN_EMAILS` | `owner@example.com`，多个邮箱用英文逗号分隔 |

打开 `https://admin-lens.example.com/admin/`，用获准邮箱登录。你可以开关检测项、导入 Markdown 或 JSON 自建题库，以及备份配置。勾选「公开题干和参考答案」并保存，访客刷新公开页即可查看并抽到这些题。通过访客域名访问 `/admin/` 会返回 403。

## 3. 保持更新

**项目代码**随 `main` 分支推送自动更新。Git 连接成功后，Cloudflare 会重新构建并发布到同一个 Worker。

**指纹库、上游题库和价格数据**由 GitHub Actions 每天北京时间 10:17 计划检查。要在上游有新版本时自动发布，请先完成首次部署，在仓库 **Settings → Secrets and variables → Actions** 填写以下四项。

| 类型 | 名称 | 值 |
| --- | --- | --- |
| Variable | `MODELLENS_REFRESH_ENABLED` | `true` |
| Variable | `MODELLENS_PUBLIC_URL` | 实际可访问的公开站点 HTTPS 地址 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Worker 所在的 Cloudflare 账户 ID |
| Secret | `CLOUDFLARE_API_TOKEN` | 有权部署该 Worker 的 Cloudflare API 令牌 |

在仓库的 **Actions → Refresh detection resources → Run workflow** 可立即验证。工作流会校验资源，测试公开页和后台权限，只有资源内容变化且验证通过才发布。访客可通过公开域名的 `/data/resources.json` 查看当前版本。

Dubias 多轮复核使用自动更新的官方 npm 指纹库和 SDK。发布前会校验包完整性、指纹数据 SHA-256，并用已知样本回归评分和浏览器三轮核验。ModelTrace 独立跟随上游 Git 快照。每份报告记录检测当时使用的版本，历史结果按原快照展示。
