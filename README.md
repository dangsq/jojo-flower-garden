# 捏捏花园

手机上的 3D 彩泥工作台。轻点放泥团，拖动搓出泥条，双指旋转视角。作品可以导出成图片，也可打印为 10 × 15 厘米的花卡。

## 本地预览

在项目目录运行以下命令，再打开 [本机花园](http://127.0.0.1:8765/)。

```sh
python3 server.py
```

本地服务带广场分页、投票和实时动态。示例作品由固定种子生成，投票保存在本次服务进程内。

## GitHub Pages

在仓库的 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。推送到 `main` 或手动运行 **Publish garden to GitHub Pages** 工作流即可发布。

默认发布工作台、花卡和可分页浏览的示例广场。要开启线上投票，在 **Settings → Secrets and variables → Actions → Variables** 中设置仓库变量 `GARDEN_API_BASE`，再运行发布工作流。值应为已部署的 HTTPS 服务地址，例如 `https://garden.example.org`。前端会在地址后追加 `/api/`，服务需支持跨域访问、作品分页、投票和 SSE 动态。

也可以先在本机检查构建结果。

```sh
python3 build_pages.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory _site
```

打开 [静态预览](http://127.0.0.1:8000/)。每次构建会重新生成 `_site/`。
