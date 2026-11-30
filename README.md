# 捏捏花园

手机上的 3D 彩泥工作台。轻点放泥团，拖动搓出泥条，双指旋转视角。作品可以导出成图片，也可打印为 10 × 15 厘米的花卡。

## CloudBase 在线花园

[打开在线花园](https://jojo-flower-garden-jojos-garden-soil-v1-d1af581b3f4.webapps.tcloudbase.com/)

当前环境为上海 `jojos-garden-soil-v1-d1af581b3f4`，静态应用名为 `jojo-flower-garden`。项目绑定保存在 `.cloudbase/project.json`。

在广场顶部点击“发布我的花”进入工作台，捏好后点击“完成并发布”，再在花卡预览里点击“发布到花园广场”。游客身份由 CloudBase 自动建立，作品名称、完整泥模型、预览图和票数持久保存。广场支持最新/人气排序、投票、举报；“我的花”支持继续捏和撤回。初始仅放 5 件花，票数从 0 开始。

新作品的名字在浏览器中即时随机组合，无需 AI 或额外接口。名字随作品保存，可以手动修改，刷新或继续捏不会重新取名。“我的花”的作品详情也支持保存花卡、打印为 10 × 15 厘米，不会替换当前工作台草稿。

同一游客身份对同一作品只能投一次，数据库使用唯一约束和事务防止重复计票。游客身份保存在当前浏览器，清除数据或换设备后无法自动找回原身份；这不等同于限制同一个现实中的人只能投票一次。

后端使用 CloudBase PostgreSQL 和私有 `garden-previews` 图片桶，无需容器。浏览器只能调用受限数据库 RPC，不能直接改作者、票数、审核状态或读取别人的模型。作品立即公开，举报进入管理队列，由管理员决定是否下架，不因举报数自动删除。

### 构建和更新

复制 `.env.example` 为 `.env.local`，填入本环境的 **Publishable Key**，将 `GARDEN_CLOUD_ENABLED` 设置为 `1`。`.env.local` 不提交到 Git；构建只把公开访问配置写进浏览器文件，拒绝 `service_role` 密钥。当前机器已配好。

```sh
python3 build_pages.py
tcb app deploy jojo-flower-garden --cwd ./_site \
  --env-id jojos-garden-soil-v1-d1af581b3f4 \
  --framework static --install-command "" --build-command "" \
  --output-dir . --deploy-path /
```

只上传 `_site/`，不要上传项目根目录。每次更新复用同一个应用名以保留地址和部署版本。CloudBase 默认域名用于开发体验；如果访问时出现平台提示页，按提示继续访问即可。

SDK 已随代码本地打包，无需手机访问第三方 CDN。修改 SDK 依赖后，用以下命令重建：

```sh
npm ci
npm run build:cloudbase
```

数据库迁移已应用，后续改表需新增版本文件。结构、权限和验证方式见 `cloudbase/tests/README.md`。本地 Python 预览默认使用 5 件示例；体验版当前不支持添加本机安全域名，真实云端交互通过上述在线域名验证。

### 查看举报和下架

以下命令使用管理员本机 `tcb login` 的权限，管理密钥不进入网页。先查看举报，再核对作品后执行下架：

```sh
python3 scripts/garden-admin.py reports
python3 scripts/garden-admin.py hide 作品UUID
python3 scripts/garden-admin.py hide 作品UUID --yes
python3 scripts/garden-admin.py restore 作品UUID --yes
```

撤回和下架均保留原始记录。用户已撤回的作品不能由恢复命令重新公开；作者仍可在“我的花”中继续捏。下架后停止签发公开预览链接，先前签发的链接最多保留 2 分钟，已被他人下载的图片无法撤回。

## 本地预览

在项目目录运行以下命令，再打开 [本机花园](http://127.0.0.1:8765/)。

```sh
python3 server.py
```

本地服务带广场分页、投票和实时动态。示例作品由固定种子生成，投票保存在本次服务进程内。

## GitHub Pages

在仓库的 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。推送到 `main` 或手动运行 **Publish garden to GitHub Pages** 工作流即可发布。

GitHub Pages 默认发布工作台、花卡和 5 件示例作品。真实发布和投票使用上方的 CloudBase 在线花园。保留旧版 HTTP API 接入方式：在 **Settings → Secrets and variables → Actions → Variables** 中设置 `GARDEN_API_BASE` 为已部署的 HTTPS 服务地址，前端会在地址后追加 `/api/`；服务需支持跨域访问、作品分页、投票和 SSE 动态。

也可以先在本机检查构建结果。

```sh
python3 build_pages.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory _site
```

打开 [静态预览](http://127.0.0.1:8000/)。每次构建会重新生成 `_site/`。
