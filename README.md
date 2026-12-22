# 栖图 Qitu

**简体中文** · [English](README.en.md)

![栖图 Qitu](public/logo.svg)

**栖图 Qitu — 图片栖身之处。** 一个可以自部署的图床系统：上传图片，拿到直链。个人版免费开源（AGPL-3.0），专业版一次买断、终身使用。

- 官网：https://slove.github.io/qitu/
- 官方演示站：https://img.cangbao.ge （演示账号 demo@qitu.example / qitu-demo，可试上传）
- 购买专业版：https://www.creem.io/product/prod_pt2DM0Afa83IBJzULbldk （尝鲜价 ¥98 一次买断，Creem 以 $14.99 结算）

## 界面预览

![首页](docs/screenshots/home.png)

| 公开图库 | 后台数据概览 |
|---|---|
| ![公开图库](docs/screenshots/gallery.jpg) | ![后台数据概览](docs/screenshots/admin.png) |

| 价格页 | 深色首页 |
|---|---|
| ![价格页](docs/screenshots/pricing.png) | ![深色首页](docs/screenshots/home-dark.png) |

<p align="center"><img src="docs/screenshots/home-mobile.png" width="320" alt="手机端首页"></p>

## 功能

- 前台：首页上传（拖拽 / 点击 / 粘贴）、公开图库、图片分享详情、价格页、API 文档、登录注册
- 后台：数据概览、上传（含 URL 远程抓取，带 SSRF 防护）、我的图片（搜索/筛选/批量）、相册（含整册分享）、存储与分发、API 令牌（可限权限范围）、用户管理、访问统计、内容审核与安全（人工队列 + AI 预审 + 举报处理）、授权、系统设置
- 直链与四种引用格式（直链 / Markdown / HTML / BBCode），公开/私有权限隔离
- 内容哈希去重、缩略图、自动转 WebP、去除 EXIF、Referer 防盗链、多域名、CDN 缓存时长、人工审核队列、AI 预审（自备 OpenAI 兼容视觉接口）、新用户观察期、游客上传（可开关）、访问统计
- 明暗主题、小屏适配
- 技术栈：Node.js 单服务（仅依赖 `sharp`）+ SQLite（Node 内置 `node:sqlite`）+ 本地存储，部署简单、备份就是拷数据卷

## 个人版 vs 专业版

| | 个人版（免费） | 专业版（¥98 一次买断） |
|---|---|---|
| 授权 | AGPL-3.0 开源 | 商业授权，闭源部分不在本仓库 |
| 用户 | 单管理员 | 多用户与开放注册 |
| 存储 | 本地存储 | 对象存储 S3 / R2 / OSS / COS（S3 兼容协议，后台填 Endpoint/Bucket/密钥即用） |
| 域名 | 本站域名 | 自定义图片域名 / CDN |
| API 令牌 | 1 个 | 不限 |
| 水印 | — | ✓ |
| 防盗链 | 基础 Referer 白名单 | 高级防盗链 |
| 审核与统计 | 人工审核、基础统计 | AI 内容审核（自备 OpenAI 兼容接口）、访问统计 |
| 品牌 | 保留栖图标识 | 去除品牌标识（白标） |
| 价格 | ¥0 | 尝鲜价 ¥98 一次买断，终身使用，无订阅无续费 |

购买后授权码由 Creem 发放到邮箱（也显示在订单确认页），在自己部署的栖图后台「授权」页填入激活；授权码不过期，一份授权最多同时激活 3 套部署。也可以先用个人版，登录后台后从左下角升级入口直接购买。

> 说明：本仓库是个人版（开源部分）。专业版为闭源商业授权，其功能代码不在本仓库中；仓库内的版本机制（购买入口、授权码验码、功能锁定提示）是公开的。

## Docker 一键部署（推荐）

前置：服务器装好 Docker 与 Docker Compose，域名解析到服务器。

```bash
git clone https://github.com/slove/qitu.git qitu && cd qitu
cp .env.example .env
# 编辑 .env：SESSION_SECRET 改成长随机串，ADMIN_* 改成你的管理员账号
# 编辑 Caddyfile：把 img.example.com 换成你的域名
docker compose up -d --build
docker compose logs -f
```

应用只监听本机 `127.0.0.1:3000`，由 Caddy 反代并自动申请 HTTPS 证书。如果服务器已有 Nginx/宝塔占用 80/443，只起应用服务并自行反代：

```bash
docker compose up -d --build qitu
# 参考 nginx.conf.example 反代到 127.0.0.1:3000，证书自行管理
```

第一个注册的用户自动成为管理员；也可以用 `.env` 里的 `ADMIN_EMAIL` / `ADMIN_PASSWORD` 在首次启动时预置管理员。

## 手动部署

需要 Node.js >= 22（推荐 24）。

```bash
cp .env.example .env   # 改 SESSION_SECRET 和管理员账号
npm install
npm start              # http://localhost:3000
```

生产环境请放在 HTTPS 反向代理之后，并注意把请求体大小上限调到不小于后台设置的单文件上限。

## 环境变量

| 变量 | 说明 |
|---|---|
| `SESSION_SECRET` | 会话签名密钥，必填，长随机串（不设则重启后登录失效） |
| `ADMIN_USERNAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` | 首次启动预置管理员（可选） |
| `PORT` / `HOST` | 监听端口 / 地址，默认 `3000` / `0.0.0.0` |
| `DATA_DIR` | 数据目录（SQLite + 原图 + 缩略图），默认 `./data`，Docker 内为 `/data` |
| `CREEM_PRODUCT_ID` | 专业版 Creem 商品 ID（默认已内置，一般不用改） |
| `CREEM_API_BASE` | Creem 验码 API 地址，默认 `https://api.creem.io`（测试模式可用 `https://test-api.creem.io`） |
| `QITU_BUY_URL` | 购买链接覆盖（默认由商品 ID 生成） |

站点名、注册开关、默认配额、上传限制、防盗链、图片处理、审核方式都在后台设置页修改，立即生效。密钥只放 `.env`，不要提交到仓库。

## 数据与备份

所有数据在数据目录/卷里：`app.db`（SQLite）+ `uploads/`（原图）+ `thumbs/`（缩略图）。

```bash
# Docker 卷备份（卷名以 docker volume ls 为准，通常是 <目录名>_qitu-data）
docker run --rm -v qitu_qitu-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/qitu-data-$(date +%F).tar.gz -C /data .
```

## API 摘要

- `POST /api/upload`（multipart，字段 `file`，可选 `album_id/visibility/tags`；登录会话或 `Authorization: Bearer <令牌>`）
- `POST /api/upload/url`（JSON `{url, visibility}`，内网地址会被 SSRF 防护拦截）
- `GET/PATCH/DELETE /api/images[/:id]`、`POST /api/images/batch`
- `GET/POST/PATCH/DELETE /api/albums[/:id]`
- `GET /api/stats/overview?days=7|30`
- 直链 `GET /i/<public_id>.<ext>`，缩略图 `GET /t/<public_id>.webp`

PicGo 选「自定义 Web 图床」：上传地址 `https://你的域名/api/upload`，参数名 `file`，请求头加 `Authorization: Bearer <令牌>`，JSON 路径填 `url`。Typora 图片上传选 PicGo 即可。

## 开源协议

个人版以 **GNU Affero General Public License v3.0（AGPL-3.0）** 开源，协议全文见 [LICENSE](LICENSE)。

简单说：你可以自由使用、修改、自部署；但如果你修改后通过网络向他人提供服务，或分发修改版，必须同样以 AGPL-3.0 公开你的源代码。

专业版为闭源商业软件，不在本仓库内，不适用 AGPL-3.0；购买专业版即获得其商业使用授权（一次买断、终身使用）。
