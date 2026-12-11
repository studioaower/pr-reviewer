# PR Reviewer · 代码深度评审与真机压测档案库

在线访问首页（GitHub Pages）：**https://studioaower.github.io/pr-reviewer/**

## 已归档报告

| 仓库 & PR | 结论 | 压测规模 | 在线报告 | PDF 下载 |
| :--- | :---: | :--- | :---: | :---: |
| [Ascend/MindIE-Motor#1861](https://gitcode.com/Ascend/MindIE-Motor/pull/1861) · Coordinator SLO 感知调度与动态流控 | 🔴 Request Changes（6×P0） | 24× 昇腾 910B3 · 78.6 分钟 · 67,355 请求 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861/pr1861_complete_report.pdf) |

## 目录结构（单 GitHub Pages 托管无限份 PR 报告）

```text
pr-reviewer/
├── index.html                           # 首页 PR 评审大厅（自动读取 reports.json）
├── reports.json                         # 所有 PR 报告注册表
├── .nojekyll                            # 禁用 Jekyll，原样发布静态文件
└── reports/
    └── mindie-motor-pr-1861/
        ├── index.html                   # 交互式 PDF 风格完整报告（含整改方案与详细数据）
        ├── pr1861_complete_report.pdf   # 10 页 A4 矢量 PDF 报告
        ├── charts/                      # 7 张 Retina PNG 实测图表
        ├── docs/                        # 完整 Markdown 评审与压测文档
        └── data/                        # analytics_master.json + CSV + 复现单测脚本
```

### 如何添加下一份 PR 评审报告？（无需新开 Pages）

1. 新建目录 `reports/<repo>-pr-<number>/`，放入该 PR 的 `index.html`、`*.pdf`、`data/`、`docs/` 等文件；
2. 在根目录 `reports.json` 数组顶部追加一条该 PR 的元数据；
3. `git push origin main` 后约 30 秒自动发布至 `https://studioaower.github.io/pr-reviewer/reports/<repo>-pr-<number>/`。
