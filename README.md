# MovieSMX

## 下载

Windows 10/11 x64：[最新版本 Releases](https://github.com/sunmanxu/MovieSMX/releases/latest) —— `MovieSMX-*-x64.exe` 安装版（默认装到 `E:\Program Files\MovieSMX`），`.zip` 是便携版。

从零写的桌面影视播放器。只做四件事：**搜片、播片、续播、看直播**，外加收藏历史和弹幕。

Electron + React + TypeScript，播放器内核用 ArtPlayer，HLS 用 hls.js。业务代码全部自研，没有 fork 任何现成播放器项目。

## 能干什么

- **首页**：继续观看（按最近看的排，没看完才出现）+ 最新上线 + 按分类归堆的横排
- **搜索**：输入片名回车，同时问所有订阅站点，同名结果合并成一张卡，进去能看到几个源
- **详情**：简介、评分、线路切换、选集，之前看过的那一集会有黄色标记
- **播放**：无边框沉浸式，窗口按钮嵌在播放器顶栏里；自动记住进度，再次打开直接接着放；播完自动下一集；播放中随时切线路 / 换片源
- **弹幕**：接本机弹幕服务（默认 `http://127.0.0.1:9321`），可开关、调不透明度、选上半屏或满屏
- **直播**：按分组列频道，搜频道名，点开就播
- **收藏与历史**：收藏、观看记录、删除单条、清空
- **设置**：订阅管理（URL 或本地 JSON）、自动下一集、弹幕偏好、数据目录

## 开发

```bash
npm install
npm run dev          # 开发
npm run dev:debug    # 开发 + 9222 调试端口
npm run typecheck    # 两套 tsconfig 都过一遍
npm run build:win    # 打包 exe / zip
```

## 数据放哪

- 打包后：优先 exe 同级的 `data/`，不可写就退回 `%APPDATA%/MovieSMX`
- 开发时：项目下的 `data/`
- 文件：`subs.json`（订阅与站点）、`library.json`（历史与收藏）、`settings.json`、`window.json`（窗口位置大小）
- 缓存和单实例锁在 `data/profile/`，跟旧版装在同一台机器上也不会互相抢

第一次启动会尝试从旧版 `E:\Program Files\MovieSMX\data` 接管订阅、历史和收藏；没有就落一份内置的公开采集站清单。

## 界面约定

- 自绘窗口栏，没有任何系统标题栏
- 播放页整页沉浸，顶栏半透明压在画面上
- 所有可点区域最小 30px 高，Esc 逐层退出（先收抽屉，再退页面），`/` 聚焦搜索

## 说明

程序本身不含任何影视内容，片源来自你自己填的订阅；弹幕来自你本机跑的弹幕聚合服务。

