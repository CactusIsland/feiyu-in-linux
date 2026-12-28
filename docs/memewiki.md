# 在本地维护梗百科

需要 Node.js 24 和可写的模块数据目录。首次启用会在模块自己的数据目录创建 `memes.db`，没有预装词条，也不会联网抓取。启动日志和状态接口分别显示通用词条总数与群内词条总数。通用词库为 0 条时，群内词条已经可以使用。

## 在群里添加自己的词

按机器人原有的主人命令权限，在目标群依次发送以下命令。

```text
/黑话 月亮糖 我们做的糯米小点心
/梗 月亮糖
/黑话 列表
/黑话 删除 月亮糖
```

重复添加同一个词会更新本群的释义。查询时先查当前群，再查通用词库。私聊和其他群看不到本群的自定义释义。

## 离线导入通用词条

把自己编写或获准使用的词条保存成 UTF-8 文件，例如 `my-words.json`。每条都需要非空的 `title` 和 `summary`。`aliases` 与 `tags` 可用字符串或字符串数组，`usage` 为可选文字。

```json
[
  {
    "title": "纸月钟",
    "summary": "我们用纸板做的月亮形挂钟。",
    "aliases": ["月钟", "纸板钟"],
    "usage": "把纸月钟挂到窗边。",
    "tags": ["手工"]
  }
]
```

从仓库根目录运行以下命令。

```bash
node tools/import-memewiki.mjs my-words.json
```

默认路径是 `$DSH_HOME/plugins-data/aurabot/modules-data/memewiki/memes.db`。未设置 `DSH_HOME` 时使用当前用户主目录下的 `.dsh`。如果与机器人进程的目录不同，可把实际数据库路径作为第二个参数。首次向已有库导入前，建议先备份。

```bash
node tools/import-memewiki.mjs my-words.json /path/to/memes.db
```

导入仅追加新标题，同名跳过，群词条保持原样。格式错误或批量写入失败时不会留下部分新增词条。不要把本地数据库和群词条提交到公开仓库。

## 本地验证

```bash
node --test tests/memewiki.test.mjs
```

测试使用临时目录与虚构词条，结束后自动清理。
