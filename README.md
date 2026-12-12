# PR Reviewer · 代码深度评审与真机压测档案库

在线访问首页（GitHub Pages）：**https://studioaower.github.io/pr-reviewer/**

## 已归档报告

| 仓库 & PR / 专题 | 结论 | 压测规模 | 在线报告 | PDF 下载 |
| :--- | :---: | :--- | :---: | :---: |
| [Ascend/MindIE-Motor#1622+1847 方案二](https://gitcode.com/aower/memcache/pull/1) · 24 卡 + 192 GiB RoCE RDMA 实机自治排空（一期主推） | 🟢 Approved（24卡+RDMA 0 溢出 · 111/111 UT） | 24×昇腾 + 192 GiB RDMA · 18.3 分钟 · 16,949 请求 (0 错) + 5 项 RDMA 实测 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2/pr1622_scheme2_complete_report.pdf) |
| [MindIE-Motor + MemCache 深度代码审计](https://gitcode.com/aower/MindIE-Motor/pulls) · 14 项实锤 Bug、32 需求真机全检与 16 卡实测 | 🔴 Action Required（5×P0 / 6×P1 · 1,272% CPU 抓证） | 16×昇腾 910B3 + 128 GiB · 11.1 分钟 · 6,946 请求 (0 错) + 32 需求全检 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/repo-bug-optimization-audit/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/repo-bug-optimization-audit/repo_bug_optimization_audit.pdf) |
| [Ascend/MindIE-Motor#1622](https://gitcode.com/aower/MindIE-Motor/pulls) · DaemonSet KV 池化方案三与 9-Span 追踪 | 🟢 Approved（推荐方案三） | 24× 昇腾 910B3 + 192 GiB MemCache · 81.0 分钟 · 32,841 请求 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622/pr1622_complete_report.pdf) |
| KV-Product · 32 项需求全景审计与 16 卡核心调度/容灾实测（R11 / D01 / D05 / D11+E08 / D02） | 🟢 Verified（7 端到端 + 3 内核 / 32） | 16× 昇腾（8×910B3+8×910B2）+ 128 GiB MemCache · 80.0 分钟 · 29,851 请求 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/kv-pooling-requirements-eval/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/kv-pooling-requirements-eval/kv_requirements_complete_report.pdf) |
| [Ascend/MindIE-Motor#1861](https://gitcode.com/Ascend/MindIE-Motor/pull/1861) · Coordinator SLO 感知调度与动态流控 | 🔴 Request Changes（6×P0） | 24× 昇腾 910B3 · 78.6 分钟 · 67,355 请求 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861/pr1861_complete_report.pdf) |

## 目录结构（单 GitHub Pages 托管无限份 PR 报告）

```text
pr-reviewer/
├── index.html                           # 首页 PR 评审大厅（自动读取 reports.json）
├── reports.json                         # 所有 PR 报告注册表
├── .nojekyll                            # 禁用 Jekyll，原样发布静态文件
└── reports/
    ├── mindie-motor-pr-1622/
    │   ├── index.html                   # 交互式 PDF 风格完整报告（24卡 81分钟实测）
    │   ├── pr1622_complete_report.pdf   # 12 页 A4 矢量 PDF 报告
    │   ├── charts/                      # 6 张 2K Retina PNG 实测图表
    │   ├── docs/                        # 专业版 + 通俗易懂版 Markdown 报告
    │   └── data/                        # 81 分钟全量聚合遥测 + OTel Trace 原数据
    ├── kv-pooling-requirements-eval/
    │   ├── index.html                   # 交互式 PDF 风格完整报告（32 项需求 + 16卡 80分钟）
    │   ├── kv_requirements_complete_report.pdf # 10 页 A4 矢量 PDF 报告
    │   ├── charts/                      # 4 张 Batch 2/3 2K Retina PNG 图表
    │   ├── patches/                     # D01 5行修复补丁 & D01→D05 6行顺序补丁
    │   └── data/                        # 32 项 Linux 审计 JSON + 13 阶段实测原数据
    └── mindie-motor-pr-1861/
        ├── index.html                   # 交互式 PDF 风格完整报告（含整改方案与详细数据）
        ├── pr1861_complete_report.pdf   # 18 页 A4 矢量 PDF 报告
        ├── charts/                      # 7 张 Retina PNG 实测图表
        ├── docs/                        # 完整 Markdown 评审与压测文档
        └── data/                        # analytics_master.json + CSV + 复现单测脚本
```

### 如何添加下一份 PR 评审报告？（无需新开 Pages）

1. 新建目录 `reports/<repo>-pr-<number>/`，放入该 PR 的 `index.html`、`*.pdf`、`data/`、`docs/` 等文件；
2. 在根目录 `reports.json` 数组顶部追加一条该 PR 的元数据；
3. `git push origin main` 后约 30 秒自动发布至 `https://studioaower.github.io/pr-reviewer/reports/<repo>-pr-<number>/`。
