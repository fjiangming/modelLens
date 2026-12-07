# ModelLens 模型检测工作台

ModelLens 提供面向访客的 Cloudflare 公开检测站，以及供站主使用的 Python 个人工作台。准备对外开放服务时，请部署本目录的 Cloudflare Worker。

## 公开站点架构

| 入口 | 使用者 | 执行与数据位置 |
|---|---|---|
| 公开域名的 `/` | 访客 | 浏览器直接调用模型端点或选定的检测服务，自动汇总结果。最近报告保存在该浏览器，可导出 HTML 或 JSON。 |
| 管理域名的 `/admin/` | 通过 Cloudflare Access 的站主 | 开关检测项、管理公开题库、备份或恢复站点配置。服务端逐次验证管理页面、脚本和 API 的访问权限。 |
| `127.0.0.1:8740` | 本机使用者 | 浏览器执行 ModelTrace，Python 执行其他任务并将报告写入本机 SQLite。 |

**检测密钥**。公开页默认只在当前页面内存中使用密钥。访客勾选「在此浏览器记住」并发起检测后，才写入当前源的浏览器存储。模型密钥绑定协议和完整目标端点，平台密钥绑定对应平台。更换模型地址不会将原密钥带到新地址。「清除浏览器中的检测密钥」清除所有公开站点检测凭据。浏览器存储没有独立加密，使用共享设备时请保持默认设置。

公开页的模型检测密钥仅发往选定的模型端点和访客当次授权的远程平台。ModelTrace 在浏览器内生成挑战、直连模型并比对指纹。Cloudflare 仅提供静态资源和站点目录。

**检测前的用量预估**。公开页按本次勾选的检测项、TestLLM 模式、抽题数和采样轮次估算输入与输出 token。浏览器根据模型 ID 匹配随站点发布的公开价格，自动显示本次预计消耗的美元额度。金额等于输入和输出 token 分别乘以对应单价后相加。缓存按普通输入价估算，渠道倍率和折扣以实际账单为准。CCTest 每次提交扣 1 次平台额度，页面另列其次卡成本。

展开「计价依据」可查看所用型号、每百万 token 的输入和输出价格及快照日期。型号为空或未收录时，页面标出参考型号。Messages 协议使用 Claude Sonnet 4.6 示例价，Chat 和 Responses 协议使用 GPT-4.1 示例价。浏览器使用型号、协议和服务地址匹配本地价目表，访客在填写密钥前即可查看预算。站主更新价目表时，可运行 `npm run pricing:refresh`，再按部署流程发布新快照。[models.dev 公开价目表](https://models.dev/)

BazaarLink 用量取该平台公开端点中两款 Claude 模型的输入、输出 token 中位数，随检测资源刷新。CCTest 的 token 范围和套餐折算取自官网说明，TestLLM 采用本项目的估算参数。实际账单以模型和平台记录为准。[CCTest FAQ](https://cctest.ai/faq) · [CCTest 次数包](https://cctest.ai/pricing) · [BazaarLink 公开统计](https://bazaarlink.ai/api/probe/run-estimate?model=claude-sonnet-4-6)

**检测范围**。浏览器支持 OpenAI Chat、Responses、Anthropic Messages、公开题库逐题判分、原样/改头/改尾缓存读数、固定回执的改写迹象、完整响应延迟，以及 ModelTrace 和 Dubias 两种指纹检测。缓存的显式零与缺失字段分开统计。固定输出出现偏差只能作为行为线索。指纹报告记录实际参考库哈希。

浏览器直接请求的服务需要支持 HTTPS 和 CORS。内置检测要求模型端点允许公开页的 Origin。单独运行第三方检测时，浏览器请求检测服务，模型端点由检测服务访问。停止等待、网络超时或浏览器拒绝读取响应后，已提交的第三方任务仍可能继续执行和计费。

### 公开抽题

访客默认选中四套内置题库，共 1,593 条题目。GSM8K 有 1,319 题，MGSM 中文有 250 题，《18 道推理题》有 18 题，《基础推理样题》有 6 题。「公开题库」可查看题干和参考答案。站主在后台「内置公开题库」逐库控制开放状态，关闭后目录、抽题选项及该库的数据接口同时关闭。

抽题数是合计值。公开页把所选题库按题干合并去重，再用种子抽题，「各检测项用量 → 题库作答」会列出本次实际抽中的题库和数量。选中全部四库、抽 3 题时，当前版本的种子 `26` 会抽到《18 道推理题》的 `q05`，种子 `328` 会抽到基础样题的 `s02`。仅选《18 道推理题》、抽题数填 `18`，即可逐题测完整套。题库组合、顺序、内容和种子共同决定抽样结果。

两套工作区题库的公开版本取自仓库中明确列入目录的维护文件。个人工作台编辑的是本机 SQLite 草稿。要把草稿改动发布成新的内置版本，可从工作台导出 Markdown，更新对应维护文件并重新构建发布。后台另外提供一个可独立发布的自建题库位置。升级已有站点时只补入之前没有开关的新增库，站主此后关闭的选择会保存。[18 道推理题](demo/banks/reasoning-18.md) · [基础推理样题](demo/banks/starter.md)

### 两个版本的差异

个人工作台由浏览器执行 ModelTrace，Python 执行其他任务，把连接配置、题库草稿及报告写入本机 SQLite。公开站用 Cloudflare 保存站点配置，浏览器直接向选定的服务发请求。两端共用 ModelTrace 实现和外部检测资源清单。公开构建、数据路由、管理员开关和访客选项共用一份公开题库目录。

| 项目 | 本机个人工作台 | 公开检测服务 |
| --- | --- | --- |
| 题库与判分 | 两套工作区题库及五套基准。BBEH Mini 使用官方评分，MBPP、HumanEval 用本机 Docker 执行测试。工作区题可整卷作答或逐题判分 | 四套内置题库和站主发布的自建题，浏览器逐题判分。两套工作区内置题支持分数、等值小数、有序答案和带题号的回执 |
| 采样与对照 | 常规入口默认 GSM8K、5 题、3 轮，缓存前缀 1,536 块，可改参数并添加对照模型。《18 道推理题》专用入口默认整卷 18 题 | 默认选中四库、3 题、10 轮。缓存前缀默认 768 块，可选 1,536 块。抽题种子默认 42，缓存对照种子可独立设置。两端抽题算法不同 |
| 缓存、延迟与改写 | 缓存分三组，支持流式首文本耗时、总延迟和对照结果。JSON 回执按结构比对 | 三组缓存分别记录命中、已上报轮数和缓存 token 占比。独立的短提示流式测量首文本中位数与总耗时 P50/P95。JSON 回执按文本比对 |
| 第三方与费用 | 提供 BazaarLink、CCTest，可扩展 HTTP 提交、轮询及本地规则 | 另有 TestLLM 多模式、token 和费用预估，CCTest 默认关闭。两端的 ModelTrace 均在浏览器执行 |
| 指纹版本 | 运行期间每六小时检查上游，支持固定快照、回退和使用已有样本复核 | 使用发布包中的快照，可配置 GitHub Actions 定期检查并部署更新。报告记录实际使用的快照 |
| 密钥、权限与报告 | 单选 ModelTrace 时仅向 Python 提交脱敏结果。其他检测按需向本机 Python 进程提交密钥。报告保存在 SQLite，可按任务状态恢复 | Cloudflare Access 验证后台身份。访客密钥直达授权接收方。最近最多 12 份报告保存在访客浏览器，支持 HTML/JSON 导出 |

### 公开站缓存与延迟

「缓存采样」提供日常 768 块、长上下文 1,536 块。公开站每块为 8 位十六进制文本，块间有一个空格，两档前缀分别为 6,911 和 13,823 个字符。个人工作台每块为 10 位。不同模型的实际输入 token 以报告内的供应商用量为准。每组每轮先预热再复读，默认 10 轮最多发出 60 次请求，切换长度会更新费用预估。

在公开页对比两个渠道时，选用同一模型、协议、前缀长度、轮数和缓存对照种子。相同设置会生成逐轮一致的测试文本，受测渠道若共享上游缓存，先后次序可能影响结果。日常检测可留空种子，每次生成新的前缀，报告保留本次种子。命中率的分母是上报读缓存 token 的复读请求数，显式零计为未命中，缺失字段单独计入覆盖统计。

延迟检测每轮用一条短提示发起一次流式请求。首文本从发出请求计至浏览器首次读到可见输出，心跳和角色信息不参与计时。总耗时计至收到完整回复。兼容端点若对同一次请求返回普通 JSON，报告保留成功次数和总耗时，首文本统计只使用实际收到文本增量的样本。

### 第三方检测项

在管理域名的 `/admin/` 打开「开放检测项目 → 第三方检测项」，按平台勾选后保存。访客刷新公开页即可选择已启用的平台，已关闭的平台会从选择列表移除。新站默认启用 TestLLM，默认关闭 CCTest。已有站点升级时会添加 TestLLM，并保留站主保存过的 CCTest 选择。之后关闭 TestLLM 的选择会一直保留。

BazaarLink、CCTest 和 TestLLM 使用平台的固定地址。ModelTrace 显示在「内置检测项」，后台同一开关控制访客能否选择。升级保留此前的启用选择，清理旧的服务地址。旧任务的报告按原执行方式展示。

| 服务 | 浏览器提交路由 | 服务返回的报告 |
|---|---|---|
| BazaarLink Probe | `https://bazaarlink.ai/api/probe/run` | 渠道与协议探针，使用访客授权的待测模型密钥，按任务编号查询。 |
| CCTest | `https://cctest.ai/api/v1/check` | 需要平台密钥，使用 Anthropic Messages 连接执行渠道归因。 |
| TestLLM | `POST https://testllm.ai/api/detect` | 支持多选模式，每种模式单独提交，凭各自的 `job_id` 订阅进度、读取结果和打开官网 `/r/{id}` 原报告。 |
| ModelTrace | 浏览器直连待测模型端点 | 采样和比对均在访客设备执行。报告包含 Git 提交、指纹库 SHA-256、有效采样数、尝试数、归因结果和候选排名。 |

BazaarLink 的公开 Probe 接口只要求请求体中的待测模型 `apiKey`，按官方文档每个 IP 每小时最多提交 30 次。模型密钥由访客逐次授权。浏览器直连还需要 BazaarLink 放行站点的 Origin。2026-12-07 对本地预览和示例 HTTPS Origin 的提交预检均缺少 `Access-Control-Allow-Origin`，遇到此限制时可以使用官网检测入口。[Probe API 文档](https://bazaarlink.ai/probe-api-skill.md)

TestLLM 默认选中标准检测，可同时勾选智商、缓存率检测。Claude 的 Messages 接口还可选择后端来源、思考与签名检测。浏览器按勾选的模式依次提交，每种模式生成独立的检测结果和官网报告。变更模式后需重新确认本次授权。持有原报告链接的人可以查看对应报告。平台检测免费，模型费用按各任务实际用量累计。适配依据为官网当前检测流程。[TestLLM 检测指南](https://testllm.ai/guide/claude-relay-check) · [隐私政策](https://testllm.ai/privacy)

TestLLM 的公开说明描述了检测流程，未提供每次任务的固定 token 用量。ModelLens 采用以下预算假设估算每个任务，多选时逐项累加，详细用量在公开页「各检测项用量」中展示。推理模式计入可能的长输出，缓存模式计入多轮重复输入。探针更新、推理长度和重试都可能使实际用量超出区间。

| TestLLM 模式 | 每任务假设调用数 | 每次输入 token | 每次输出 token |
|---|---:|---:|---:|
| 标准 | 4–10 | 64–320 | 24–256 |
| 来源 | 6–14 | 80–384 | 32–384 |
| 智商 | 1–2 | 120–600 | 256–4,096 |
| 缓存率 | 3–8 | 2,048–8,192 | 8–128 |
| 思考与签名 | 1–2 | 64–384 | 256–4,096 |

ModelTrace 使用连接中指定的 Chat Completions、Responses 或 Anthropic Messages 协议。每次最多输出 4,096 token，按模型默认温度串行采样。页面尝试收集 3 份有效回答，最多请求 6 次。数字序列过短时补采。网络或 CORS 错误时停止，已经发出的请求可能计费。3 份有效回答才给出接受或拒绝归因的判定。

## 部署到 Cloudflare

### 从 GitHub 自动部署

在 **Workers & Pages → Create application** 选择从 GitHub 导入 Worker，授权 Cloudflare 访问 `fjiangming/modelLens`。已有 Worker 可在 **Settings → Builds → Connect** 绑定同一个仓库。按下表配置，首次构建成功后，每次推送至 `main` 都会触发 Cloudflare 构建和发布。[Workers Builds 配置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

| 设置 | 值 |
|---|---|
| Worker 名称 | `modellens`，与仓库根目录的 Wrangler 配置一致 |
| 生产分支 | `main` |
| 根目录 | 仓库根目录，保留默认值 |
| 构建命令 | `npm run build:production` |
| 部署命令 | `npx wrangler deploy` |
| 构建环境变量 | `NODE_VERSION=24`、`PYTHON_VERSION=3.12` |

Workers Builds 根据 `package-lock.json` 安装依赖，构建命令获取并校验最新指纹库和题库。管理域名、Access 身份验证和 Worker 运行时变量按下文配置。只使用 Git 集成时，可以跳过下文第 3 步的命令行部署。

代码推送由 Workers Builds 发布。上游指纹库可能在本仓库没有新提交时更新，这类变更由 GitHub 的定时工作流检查和发布，首次对外部署后按[检测资源自动更新](#检测资源自动更新)配置。

### 域名与管理权限

1. 准备已接入 Cloudflare 的域名，选两个主机名，例如 `lens.example.com` 给访客，`admin-lens.example.com` 给站主。项目使用 Workers Static Assets 和 SQLite-backed Durable Objects。首次部署会根据 `wrangler.jsonc` 的 `v1` 迁移创建 `SiteSettings`。默认公开检测目录可直接使用，无需预建 D1、KV 或上传本机数据库。
2. 在 Zero Trust → Access → Applications 创建 **Self-hosted** 应用，域名填整个管理主机 `admin-lens.example.com`，路径留空。添加 **Allow** 策略，只允许站主邮箱或身份组，选择身份提供方。复制应用的 **Application Audience (AUD)** 和团队域名（例如 `myteam.cloudflareaccess.com`）。公开主机供访客直接访问。
3. 构建环境安装 Node.js 24 LTS、Python 3.11+ 和 Git。在仓库根目录执行以下命令。Windows PowerShell 禁止运行 `npm.ps1` 时，使用 `npm.cmd` 和 `npx.cmd`。

```sh
npm ci
npm run test:cloud
npm run deploy:check
npx wrangler login
npm run deploy
```

4. 在 Workers & Pages → 已部署的 Worker → Settings → Domains & Routes 中，把两个主机都添加为 **Custom Domain**。在 Settings → Variables and Secrets 中添加下表的运行时变量并部署变更。仓库使用 `keep_vars: true`，命令行更新时代码会保留控制台配置的普通变量。也可以将这些设置统一维护在自己的 Wrangler 配置 `vars`，请以一个位置为准。

| 变量 | 示例值 / 来源 |
|---|---|
| `ADMIN_HOST` | `admin-lens.example.com`，仅主机名，不含协议或路径 |
| `ACCESS_TEAM_DOMAIN` | `myteam.cloudflareaccess.com`，仅团队域名 |
| `ACCESS_AUD` | 第 2 步的应用 AUD |
| `ADMIN_EMAILS` | `owner@example.com,second@example.com`，Worker 再核对登录邮箱 |
| `PUBLIC_HOST`（可选） | 单域名部署时填与 `ADMIN_HOST` 相同的主机名，使公开检测和受保护的管理路径共用该主机 |

5. 在无痕窗口打开公开域名。确认可以查看题库、选择检测项。打开管理域名应进入 Access 登录，获准邮箱登录后可访问 `/admin/`。保存一份未公开题库，确认公开目录不可见，再勾选公开并保存，刷新公开页核对题干和答案。通过公开域名或备用 `workers.dev` 地址访问 `/admin/api/settings` 应返回 403。缺少上述管理配置时管理入口也会拒绝访问。

单域名部署时将 `PUBLIC_HOST` 和 `ADMIN_HOST` 均设为该域名，在同一 Access 应用中配置 `/admin` 与 `/admin/*` 两个受保护路径，保留根路径公开。双域名部署让管理会话与访客的浏览器存储分属不同源。

Worker 使用团队 JWKS 核验签名、签发者、受众、有效期和身份声明，并限制管理主机与邮箱。管理写入还要求同源和 JSON。管理端仅存站点目录和题库，配置总大小上限 64 KiB。公开静态资产在 Worker 的路径白名单内分发；请保留 `assets.run_worker_first: true`，也不要把构建目录单独交给 Pages 或公开桶分发。代码自托管全部页面脚本，密钥输入页不需要第三方分析脚本。为保证这个边界，请在这些域名关闭会注入页面脚本的分析、标签管理和性能产品。

本地预览运行 `npm run dev`，打开 [http://127.0.0.1:8787/](http://127.0.0.1:8787/)。ModelTrace 使用随站点分发的指纹库，本机预览支持直连其他端口的 HTTP 回环模型。公网部署时模型端点应支持 HTTPS，并允许公开页的 Origin。

本地试用后台可运行 `npm run preview:admin`，打开[模拟后台](http://localhost:8788/admin/)。点「保存配置」，再刷新[配套公开页](http://127.0.0.1:8788/)查看效果。模拟服务仅监听本机回环地址，通过临时管理员身份加载真实后台。配置保存在该进程的内存中，重启后恢复默认值。

常规开发预览同样验证管理身份。运行 `python tests/check_cloud_browser.py --fixture` 可在隔离站点验证浏览器和管理员流程。

## 更新与恢复

取得更新后的代码与 `package-lock.json` 后，在同一 Worker 名称和账户下执行 `npm ci`、`npm run test:cloud`、`npm run deploy:check`、`npm run deploy`。构建只收集指定的公开资产，并校验基准题库、指纹归档和实际部署文件清单。部署使用项目根目录的 Wrangler 配置。个人工作区、SQLite、已完成任务和密钥不需要上传。维护同一个 Durable Object 类、绑定、实例名称与迁移历史，后续存储迁移使用新标签。

更新前可从管理页「备份配置」导出 JSON。恢复时「从备份载入」，核对题库公开状态，再点击「保存配置」。两个管理窗口同时编辑时，旧版本保存会提示冲突。回退程序可执行 `npx wrangler versions list`，然后 `npx wrangler rollback <VERSION_ID>`。回退代码不会还原题库或已下载的公开资料；涉及 Durable Object 迁移时，平台可能拒绝跨迁移回退，应部署兼容当前存储的新修复版本。

### 检测资源自动更新

| 资源 | 上游与校验 |
|---|---|
| ModelTrace | 从官方 GitHub 默认分支解析具体提交。挑战生成器、比对引擎、指纹库及 MIT 许可按同一提交取用。更新前运行已知 GPT、Claude 样本和未知分布回归。|
| Dubias | 从 npm 更新 `lmfpd-sdk` 评分引擎和 `lmfpd-data` 指纹库。校验两个发布包的 SHA-512 SRI、检测文件的 SHA-256，以及已知型号和无效样本的评分结果。报告记录实际使用的 SDK 版本和代码哈希。|
| 公共基准 | 检查 GSM8K、MGSM 中文、BBEH Mini、MBPP、HumanEval 的官方仓库。按原始字节保存哈希，解析题目及参考答案。BBEH 包含官方文本评分函数，验证后用于本机判分。|
| 费用预估 | 从 models.dev 更新文本模型价格，从 BazaarLink 的公开用量接口更新样本中位数，从 CCTest 官网 FAQ、价格页和接口文档更新 token 区间、次数包价格和每次提交的扣次。|
| 托管检测 | BazaarLink、CCTest、TestLLM 每次调用平台当前的检测实现。项目用协议样例验证提交、轮询和报告解析。平台出现破坏性 API 变化时需要升级对应适配器。|

站主选编的《18 道推理题》、基础样题、自建题库及自定义规则由维护者管理。定时任务只读取清单内的公开资源。检测资源清单在 `/data/resources.json`，ModelTrace 的当前版本在 `/modeltrace/version.json`。

**公开站点** 使用 `.github/workflows/reference.yml`。`main` 分支推送后，工作流会刷新上游资源并运行测试，结果可在仓库 **Actions → Refresh detection resources** 查看。定时和手动运行默认也可执行验证。首次部署成功后，在仓库 **Settings → Secrets and variables → Actions** 添加以下配置以启用定时发布。

| 类型 | 名称 | 值 |
|---|---|---|
| Variable | `MODELLENS_REFRESH_ENABLED` | `true` |
| Variable | `MODELLENS_PUBLIC_URL` | 访客 HTTPS 域名 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | 目标账户 ID |
| Secret | `CLOUDFLARE_API_TOKEN` | 限定目标账户的 Workers 部署令牌 |

工作流每天北京时间 10:17 计划运行，也可在 Actions 中选择 **Refresh detection resources → Run workflow**。启用发布后，定时和手动运行会将验证通过的快照与 `MODELLENS_PUBLIC_URL/data/resources.json` 比较，内容有变化才发布。下载或验证失败时保留已有线上版本。设置 `MODELLENS_REFRESH_ENABLED=false` 会暂停定时检查，手动运行仍可验证。访客模型密钥只在检测时使用，仓库 Secrets 中只需上述 Cloudflare 部署凭据。

**本机工作台** 运行期间每 6 小时检查。在「指纹参考库」可查看当前 ModelTrace 提交、Dubias SDK 和最近的检查结果，点击「检查上游」可立即检查。新资源写入 `.modellens/resources/` 的独立目录，全部验证通过后切换当前版本。`npm run resources:refresh` 刷新资源，`npm run resources:verify` 校验当前版本，`npm run resources:rollback` 撤回最近一次切换。上一快照不兼容时，回退到校验通过的内置快照。后续检查会跳过刚撤回的版本。Dubias 数据另有独立的更新开关和回退入口。`npm run build` 可用本地快照离线构建公开页。

**官方文档**　[Worker 静态资源路由](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) · [Access JWT 验证](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) · [Durable Objects 迁移](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) · [Worker 版本回滚](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)

## 个人工作台

以下章节适用于回环地址上的个人工作台。ModelTrace 由浏览器直连待测模型，Python 只接收脱敏比对结果。混合任务和其他检测按所选步骤将需要的密钥交给本机 Python 进程，在任务期间使用。连接表单和提交处会显示相应的接收方。

Windows 工作区运行 `.\Start-ModelLens.ps1` 可启动个人工作台，ModelTrace 随页面加载。

本机工作台使用 Python 3.11+、带 Zstandard 解压支持的 Node.js 22.15+ 以及 SQLite。仓库随附已校验的指纹 SDK 和初始指纹库。更新器在需要核对 Git 对象时使用 Git。运行工作台可执行以下命令。

```powershell
python -m modellens --port 8740
```

1. 在「模型连接」添加待测模型的 API 地址、模型 ID 和协议。支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages。可以填基础地址、带版本的 API 前缀或完整模型端点。
2. 在「API 密钥（当前浏览器）」直接粘贴密钥，免密服务可留空。密钥保存在当前浏览器、当前工作台地址的站点存储中。编辑时留空保留，填写新值可更换，勾选「清除密钥」后保存即可移除。变更服务地址后，需要为新地址填写密钥。旧版环境变量或进程密钥的用户升级后在浏览器中填写一次即可。
3. 在「发起检测」选择连接、可选的对照连接、检测项与抽题参数。调用第三方服务前，表单逐项列出接收方和是否转交目标密钥。
4. 任务页实时显示进度。报告中的「第三方检测」展示各来源自己的判定与指标。展开来源可查看探针分组、基准得分或指纹候选，以及原始回包和来源提供的报告链接。「导出可视化报告」生成可离线浏览的 HTML，「导出 JSON」保留机器可读的证据。

## 检测口径

| 检测项 | 执行与报告 |
|---|---|
| 推理与编程 | 固定题库版本、抽题种子与题目。待测与对照使用相同题目，按题库报告正确数、有效判分数、未作答和调用错误。正确率的分母是已判分题。公开榜单使用的提示模板、采样设置和本地单次抽测可能不同。 |
| 缓存 | 原样、改头、改尾各自生成独立前缀，每轮先预热、再复读。报告记录命中请求比例、缓存读取 token 占输入比例、字段上报覆盖和首文本耗时。显式零计入未命中，缺失字段计入未上报。块数是前缀的构造参数，实际 token 数以厂商 usage 为准。 |
| 指纹 | Dubias SDK 在本地分析三份样本，给出库内候选、家族、概率、样本有效性和声称型号覆盖情况。报告记录指纹库、检测数据及 SDK 哈希。「复核指纹」使用已有输出、所选数据库版本和复核开始时的 SDK，另存关联报告。 |
| 注入迹象与渠道改写 | 使用 JSON、中文固定回执、多行文本进行黑盒对照，记录重复出现的输出差异。结论限于观察到的行为；定位具体的隐藏提示词或改写位置需要网关侧记录。 |
| 可用性与延迟 | 对同一端点串行采样流式请求，展示成功数、收到流式文本的请求数、首文本中位数及端到端 P50、P95。 |

指纹数据随附一个已校验的启动版本。服务运行期间每六小时查询 npm 的 `lmfpd-data`，验证归档 SRI、分块长度、解压后的 SHA-256 和 SDK 兼容性。用户标记为可信对照、且 SDK 正确识别的采样可用于更新时回归检验。更新失败会保留当前库并在「指纹参考库」显示原因。回退后暂停启用刚撤回的版本，已生成报告始终使用原快照。上游新型号的覆盖取决于上游采样发布时间。

## 题库与代码评测

| 内置基准 | 本地题数 | 来源 |
|---|---:|---|
| GSM8K test | 1,319 | [OpenAI](https://github.com/openai/grade-school-math) |
| BBEH Mini | 460 | [Google DeepMind](https://github.com/google-deepmind/bbeh) |
| MBPP test，题号 11 至 510 | 500 | [Google Research](https://huggingface.co/datasets/google-research-datasets/mbpp) |
| HumanEval test | 164 | [OpenAI](https://github.com/openai/human-eval) |
| MGSM 中文 | 250 | [Google Research](https://github.com/google-research/url-nlp/tree/main/mgsm) |

这五套共 2,693 题，提供来源、分割、许可与文件 SHA-256。MGSM 包含 GSM8K 问题的中文翻译，跨库汇总要考虑题目相关性。工作区另外含本项目基础样题，以及从用户的题目 TXT 和参考答案 TXT 整理的 18 道推理题。

「我的题库」支持逐题增删改、双 TXT 配对预览及单文件 Markdown 往返维护。固定题号，题干可跨行，答案单独一行。选择「以此检测」可按整卷输出的 `q01 FINAL: B` 对应判分。题库发布生成只读快照，勾选后才公开答案。公开目录也可单独监听局域网端口：

```powershell
python -m modellens --public-only --host 0.0.0.0 --port 8742
```

编程题使用 Docker 在无网络、只读文件系统和受限权限、内存、CPU 与时间的容器内执行。先启动 Docker 并准备镜像：

```powershell
docker pull python:3.12-alpine
```

可通过 `MODELLENS_PYTHON_IMAGE` 指定本地镜像或固定 digest。沙箱不可用时对应题目标记为未判分。

## 检测来源

| 来源 | 接入 |
|---|---|
| CCTest | 在「检测来源」填写 CCTest 平台 API 密钥，提交 Anthropic Messages 连接，按 `taskId` 轮询并保存归因结果。[官方说明](https://cctest.ai/docs) |
| BazaarLink | 提交 Probe，按 `runId` 轮询、归档原结果和可用的分享地址。[接口说明](https://bazaarlink.ai/probe?tab=skill) |
| ModelTrace | 由浏览器采样并比对官方指纹库。Dubias 和 ModelTrace 的参考样本有重叠，报告分别保留每个来源的判定。[官方项目](https://github.com/xqy2006/ModelTrace) |
| 其他来源 | 在报告中附加 Oken、禾维、TestLLM 等平台的分享链接、原判词或获准导出的 JSON。「检测来源」也可接入自有 HTTP 服务，或创建全文、包含、JSON 字段比较规则。 |

升级后，新检测使用内置「题库作答」评测数学和推理，支持 GSM8K、MGSM 中文与自建题库。已有 EvalScope 报告仍可查看和导出。旧配置中的 EvalScope 检测项和地址会在升级时移除。

单独选择 ModelTrace 时，浏览器仅将脱敏比对结果提交给工作台归档。混合任务按其他所选检测的需要向本机 Python 进程提交凭据。

自定义 HTTP 服务接收 `POST` JSON，字段为 `baseUrl` 和 `model`。开启转发并获本次任务授权后才带 `apiKey`。服务自身的 Bearer 认证由来源配置独立设置。响应是 JSON 对象，可包含 `verdict`、`reportUrl`、`status` 和来源专属结果。工作台对已知凭据、响应头等字段脱敏并保存原始结构。

异步服务可选择「HTTP 提交与轮询」，填入提交地址和带 `{id}` 的同源结果地址。任务 ID、状态和判词都可以按 JSON 路径映射，例如 `data.taskId`、`data.status` 和 `data.verdict`。完成和失败状态使用来源自身的取值。取得的远程 ID 保存在任务记录中。

## 运行数据与验证

工作区保存在 `.modellens/workspace.sqlite3`，Dubias 指纹数据在 `.modellens/fingerprints/`，其他检测资源快照在 `.modellens/resources/`。首次启动会迁移已有 Demo 的 SQLite 题库。单选 ModelTrace 时，浏览器直接向模型采样并向工作台归档结果。其余步骤用到的密钥按任务保存在本机后端内存中，报告和导出会脱敏。能访问该浏览器站点存储的人或扩展也可能读取密钥，适合在个人浏览器使用。清除站点数据或更换浏览器后需要重新填写。

服务重启后，仍需密钥的任务会显示「等待浏览器密钥」。在原浏览器打开报告并点击「继续检测」，即可继续尚未开始的步骤或查询已有的第三方任务 ID。执行中断且未取得远程 ID 的步骤会保留中断记录，以免重复收费。指纹复核使用已存样本。

```powershell
python -m unittest discover -s demo -p test_banks.py
python -m unittest discover -s tests
python tests/check_browser.py
```

浏览器验收需要 Python Playwright 和 Chromium。HTTP 集成测试使用本机协议测试服务，使用临时数据库，不会在你的任务列表中生成示例分数。

公开预览运行时，`python tests/check_services.py --preview 8787` 会用临时回环模型验证三种协议的 ModelTrace 采样、比对、报告和密钥接收方。
