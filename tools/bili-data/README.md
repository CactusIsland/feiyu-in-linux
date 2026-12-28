# bili-data — B 站登录 / vlog / 投稿脚本

配合 `modules/bili-study` 使用。`login.mjs` 扫码登录，`vlog.py` 生成竖屏 vlog，`upload.py` 投稿。

> [!WARNING]
> `cookies.txt` 等同于 B 站账号控制权。不要提交到 Git、不要发聊天、不要放公开目录。写操作（投稿/点赞/关注/评论/私信）有账号风控风险，建议只用独立小号、低频、先预览再发。

## 文件

| 文件 | 作用 |
|---|---|
| `login.mjs` | B 站扫码登录，本地生成 `login.png`，成功后写 `cookies.txt`（600） |
| `vlog.py` | 文字 → 豆包 TTS + 字幕 + 配图背景 → 竖屏 MP4（顶部主图 + 底部文字） |
| `upload.py` | 用 `bilibili-api-python` 投稿（自动生成封面，支持 dry 预上传） |
| `my_videos.py` | 列出自己账号的视频与评论数 |
| `package.json` | `login.mjs` 的 `qrcode` 依赖 |
| `requirements.txt` | `vlog.py` / `upload.py` / `my_videos.py` 的 Python 依赖 |

## 安装和登录

从仓库根目录按 [B 站部署说明](../../docs/bilibili.md) 安装。该步骤将脚本和依赖放在同一目录，给示例服务设置 `BILI_DATA_DIR`，并说明如何以 `dsh` 身份扫码。新部署的登录文件为 `$DSH_HOME/bili-data/cookies.txt`，权限 600。模块仍兼容旧版的 `cookies_raw.txt`。

下面的手工示例适用于新安装的脚本。先在同一个 Bash 终端设置目录和调用函数。已有部署请沿用实际路径和服务账号。

```bash
export BILI_DATA_DIR="$DSH_HOME/bili-data"
run_bili_script() {
  local script="$1"
  shift
  sudo -u dsh -H env DSH_HOME="$DSH_HOME" BILI_DATA_DIR="$BILI_DATA_DIR" \
    "$BILI_DATA_DIR/.venv/bin/python" "$BILI_DATA_DIR/$script" "$@"
}
```

## vlog

```bash
run_bili_script vlog.py '{"text":"今天想说的内容"}'
```

新布局：全屏模糊底 + 顶部主图 + 底部文字区；`bg` 可选，不填从图库随机取。左上角品牌名可用 `BILI_BRAND` 覆盖（默认 `大肥鱼`）。

依赖：

- 本机 TTS 接口（默认 `http://127.0.0.1:5043/aurabot/api/ext/tts-doubao/tts?text=`）
- `ffmpeg` / `ffprobe`
- `fonts-wqy-zenhei`
- 配图背景从 `$DSH_HOME/plugins-data/aurabot/imagegen` 随机取；没有就用纯色背景

## 投稿

先在 `$BILI_DATA_DIR/videos/` 里预览生成的文件。确认需要发布后，使用 `bili-study` 的 `bili_publish` 工具并显式传入 `confirm=true`。它会检查标题、简介和标签，每天最多 2 条。直接调用 `upload.py` 会跳过模块的确认环节。即使传 `"dry":true` 也会向平台预上传，请勿将它用于离线测试。

## 我的视频

```bash
run_bili_script my_videos.py
```

输出 `bvid/aid/title/comments`。`bili-study` 的 `bili_my_videos` 工具和自动回复评论都用它。

## 模块环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `BILI_DATA_DIR` | 未设置时回退到 `/opt/bili-data` | 新安装显式指定 `$DSH_HOME/bili-data`，服务与命令行保持一致 |
| `BILI_COOKIE_FILE` | `$BILI_DATA_DIR/cookies.txt` | Cookie 文件 |
| `BILI_PYTHON` | `$BILI_DATA_DIR/.venv/bin/python` | 运行 vlog/upload/my_videos 的 Python |
| `BILI_IMAGE_DIR` | `$DSH_HOME/plugins-data/aurabot/imagegen` | vlog 背景图目录 |
| `BILI_TTS_URL` | 本机豆包 TTS | vlog 配音接口 |
| `BILI_BRAND` | `大肥鱼` | vlog 左上角品牌名 |
| `SEND_MEDIA_BIN` | 空 | 可选：自定义发视频脚本；不填用 `api.sendFile` |

## 安全

- Cookie 文件权限 600；目录 700；不要进 Git。
- 只在主人私聊挂工具；写操作需要登录态。
- 先 vlog 预览，再手动确认投稿；不要自动高频评论/关注/私信。
- 自动回复自己视频下的评论默认关闭；需要时在 `ext.bili-study.replyComments` 打开，并先小规模观察。
- B 站自动化可能违反平台条款；用独立小号，风险自负。
