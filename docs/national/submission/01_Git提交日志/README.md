# Git 提交日志

本目录内容由 Git 命令实测生成，数字原样引用，未做改写。

| 文件 | 说明 |
|---|---|
| `README.md` | 本文件：提交总数、日期分布与说明 |
| `git-log-full.txt` | `git log --date=short --pretty=format:'%h\|%ad\|%an\|%s'` 的完整输出（66 条记录） |

## 提交总数

```text
$ git log --oneline | wc -l
      66
```

共 **66 次提交**，首次提交为 `f39743b 2026-10-08 feat: init project structure and unified rules`，最新提交为 `a915918 2026-12-22 docs: 技术文档 HTML 源与新版界面截图`。

## 按日期的提交分布

```text
$ git log --date=short --pretty=format:%ad | sort | uniq -c
   1 2026-10-08
  23 2026-10-10
   3 2026-11-02
   1 2026-11-03
   1 2026-11-05
   2 2026-11-06
   1 2026-11-09
   6 2026-11-13
   3 2026-12-04
   2 2026-12-14
   3 2026-12-15
   2 2026-12-17
   5 2026-12-20
  11 2026-12-21
   2 2026-12-22
```

覆盖 **15 个不同日期**：

| 日期 | 提交数 |
|---|---|
| 2026-10-08 | 1 |
| 2026-10-10 | 23 |
| 2026-11-02 | 3 |
| 2026-11-03 | 1 |
| 2026-11-05 | 1 |
| 2026-11-06 | 2 |
| 2026-11-09 | 1 |
| 2026-11-13 | 6 |
| 2026-12-04 | 3 |
| 2026-12-14 | 2 |
| 2026-12-15 | 3 |
| 2026-12-17 | 2 |
| 2026-12-20 | 5 |
| 2026-12-21 | 11 |
| 2026-12-22 | 2 |
| **合计** | **66** |

## 最近 30 条提交

```text
$ git log --pretty=format:'%h %ad %s' --date=short | head -30
a915918 2026-12-22 docs: 技术文档 HTML 源与新版界面截图
c5ba2f4 2026-12-22 fix(demo): 禁用页面缓存并提供一键启动与本地打开提示
9ed7303 2026-12-21 feat(web): 其余页面统一导航与配色
8fa739a 2026-12-21 feat(workbench): 与监测台统一设计语言
3ab472a 2026-12-21 feat: 监测台艺术版标题与双趋势图改版，补断面垂直切片与工程标注
55a2a46 2026-12-21 feat(3d): 开启阴影并重做护岸与闸门
b0bf8f8 2026-12-21 feat(monitor): 左侧导航与主视觉改版
b7a0c7e 2026-12-21 feat(3d): 天空渐变与地形植被分层
8dd0b27 2026-12-21 fix(monitor): 移除场景带与视频素材抽帧
414fe3e 2026-12-21 chore(git): 忽略 Trae 工具产物目录
ecded9b 2026-12-21 feat(monitor): 重构监测台为3D主视图与河段刻度带
36514dd 2026-12-21 style(design): 建立深色设计令牌与字体层级
da5f7f1 2026-12-21 chore(git): 忽略本地备份、上传目录与打包文件
d0ae380 2026-12-20 chore: 冻结国赛改造前基线并新增改造总规划
9cdf9f6 2026-12-20 wip(3d): 护岸闸门与断面光效初版（待P3重做）
fa0182c 2026-12-20 docs(national): 原片替换版剪辑指令
ebc5d6d 2026-12-20 docs(national): 新增成片剪辑与交付流程
06e328b 2026-12-20 docs(national): 新增室内分镜拍摄执行单
10de3a1 2026-12-17 feat(3d): 地形位移与水面着色器升级
91d7d6f 2026-12-17 docs(3d): 新增3D视图合规升级分阶段提示词
60dd45c 2026-12-15 docs(national): 补全全片逐镜执行指令
cad1880 2026-12-15 docs(national): 新增湖边场景逐镜AI生成指令
95f653e 2026-12-15 docs(national): 增加AI素材去假感指南与后期脚本
77613ba 2026-12-14 docs(national): 补充可直接粘贴的逐镜AI生成指令
bd1c696 2026-12-14 docs(national): 补充AI生成镜头的详细提示词与验收标准
a06c969 2026-12-04 docs(national): 补充待拍镜头清单与拍摄风险预案
4c88bbc 2026-12-04 docs(national): 完成国赛视频分镜设计与A/B段旁白
5461036 2026-12-04 docs(national): 新增国赛视频参考案例分析框架
1327af5 2026-11-13 docs: 移除早期技术说明草稿，最终版随参赛材料提交
9428ab1 2026-11-13 docs(test): 更新全量测试实测数量为156 passed
```

完整 66 条记录见同目录 `git-log-full.txt`。

## 关于作者邮箱的如实说明

```text
$ git log --pretty=format:'%ae' | sort | uniq -c
   6 3202923417@qq.com
  60 xiaoyi@xiaoyideMacBook-Air.local
```

| 作者署名 | 邮箱 | 提交数 |
|---|---|---|
| 萧逸 | `xiaoyi@xiaoyideMacBook-Air.local` | 60 |
| zzflorazz | `3202923417@qq.com` | 6 |

事实说明：

- 早期 **60 条**提交使用本机默认邮箱 `xiaoyi@xiaoyideMacBook-Air.local`。该邮箱不是 GitHub 账号邮箱，因此这 60 条提交**未被 GitHub 贡献图统计**，在仓库主页的 Contribution 中不可见。
- 自 **2026-12-21** 起，新提交改用 GitHub 账号邮箱 `3202923417@qq.com`（署名 `zzflorazz`），包括 2026-12-21 的 3 条（`9ed7303`、`8fa739a`、`3ab472a`）与 2026-12-22 的 2 条（`c5ba2f4`、`a915918`）。
- 另有 1 条 `3202923417@qq.com` 的提交为 2026-10-10 的 `Initial commit`，由 GitHub 网页端创建，属于账号邮箱，不含在「自 2026-12-21 起」的口径内。

这是对提交数据的如实说明，不是掩饰：

- 提交**时间线真实**，全部 66 条提交按上表日期分布，无集中回填。
- **历史未被改写**：未执行 `git commit --amend`、`git rebase`、`git filter-branch` 等操作，已有提交的哈希保持不变（例如省赛材料记录的 `9428ab1`、`4c8a9e7`、`796c925`、`c39251b` 在当前仓库仍可检出）。
- 邮箱差异只影响 GitHub 贡献图的归属显示，不影响提交内容、时间与顺序。

## 未提交的内容

`data/trace.db`、`data/simulated_candidates.jsonl`、`data/simulated_contract.jsonl`、`.venv/`、`project.zip`、`.uploads/` 按 `.gitignore` 规则不入库；其中数据库与训练数据为运行时生成物，可由 `scripts/` 下脚本重建。
