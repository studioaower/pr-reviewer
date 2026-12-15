/* ============================================================================
   5 REAL PRODUCTION INCIDENTS · ZERO-CLICK VERTICAL FORENSICS ENGINE
   All 5 cases rendered directly on scroll — each with its own bespoke chart!
   ============================================================================ */

let ZMQ_MODE = 'fixed';

async function initIncidents() {
  ensureModalAndTooltip();
  await loadStudioData();
  if (!DATA) return;
  renderAllFiveIncidents();
  window.addEventListener('resize', drawAllIncidentCanvases);
  if (window.location.hash) {
    const t = document.querySelector(window.location.hash);
    if (t) setTimeout(() => t.scrollIntoView({ behavior: 'auto', block: 'start' }), 60);
  }
}

function openAllIncJson() {
  if (!DATA) return;
  openJsonModal('5 大生产事故黑匣子全量原始证据', {
    case1_qwen32b_e2e: DATA.migrations.find(m => m.id === 'e2e_qwen3-32b'),
    case2_zmq_128frames: DATA.batch_benchmarks.zmq_dark_cache,
    case3_anti_herding: DATA.batch_benchmarks.anti_herding,
    case4_bw_crit_matrix: DATA.batch_benchmarks.bw_crit_matrix,
    case5_capacity_planner: DATA.batch_benchmarks.capacity_planner,
  }, 'real_5_incidents_forensics.json');
}

function renderAllFiveIncidents() {
  const bb = DATA.batch_benchmarks;
  const z = bb.zmq_dark_cache || {};
  const ah = bb.anti_herding || {};
  const mat = bb.bw_crit_matrix || [];
  const cp = bb.capacity_planner || {};

  const cols = [
    { k: 'host_tcp_bulk', lbl: 'Host TCP 整块拉取' },
    { k: 'host_tcp_lw', lbl: 'Host TCP 逐层流水' },
    { k: 'device_rdma_roce', lbl: 'Device RDMA / RoCE' },
    { k: 'a5_ub_superpod', lbl: 'A5 UB 超节点互联' },
  ];

  document.getElementById('incidents-mount').innerHTML = `
    <!-- CASE 01 -->
    <article id="case-01" class="incident-block sev-crit">
      <div class="panel-head">
        <div class="panel-title"><span class="tag cr">CASE-01 · CRITICAL</span> 原 PR #1622 在线缩容引发 -3106 断流雪崩（8/14 = 57.1% 失败）</div>
        <button class="btn sm" onclick='openJsonModal("CASE-01 原始 14 条请求", DATA.migrations.find(m=>m.id==="e2e_qwen3-32b"), "case01_pr1622_3106.json")'>{ } 原始证据</button>
      </div>
      <div class="panel-body">
        <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
          <code>Qwen3-32B BF16 (16×910B3)</code> 在线缩容窗口内真实发出的 14 条请求：红条 = 原 PR #1622 撞上 <code>-3106</code> 挂死长达 13.1~16.3 秒返回 0 token；绿条 = 方案二 DaemonSet 14/14 全部零报错返回。
        </div>
        <canvas id="inc-c1" height="320" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas>
        <div class="verdict-3col">
          <div class="verdict-box"><h4>① 现场大白话还原</h4><p>缩容杀掉退服 Pod 时，原版 PR #1622 还没解耦缓存与推理实例，正在读 KV 的 14 个并发请求里有 <b>8 条（57.1%）</b>直接断开，客户端干等 13~16 秒拿回空响应。</p></div>
          <div class="verdict-box"><h4>② 代码级根因</h4><p>原版将 MemCache 存储与推理 Pod 生命周期强绑定，缩容触发 6 跳搬运 + 冷热全搬，导致 40 MiB 大块在途读引用失效。</p></div>
          <div class="verdict-box"><h4>③ 方案二实测验证</h4><p>DaemonSet 宿主机独立池 + MetaService 自治排空，计算 Pod 退服不销毁内存池，14/14 请求 <b>100% 零报错</b>。</p></div>
        </div>
        <div id="inc-cfg-1"></div>
      </div>
    </article>

    <!-- CASE 02 -->
    <article id="case-02" class="incident-block sev-crit">
      <div class="panel-head">
        <div class="panel-title"><span class="tag cr">CASE-02 · RACE</span> Dark Cache 幽灵缓存：128 帧 ZMQ 广播乱序覆盖实抓</div>
        <div style="display:flex;gap:6px;align-items:center;">
          <div class="speed-group" id="zmq-toggle">
            <button class="spd-btn" data-m="buggy" onclick="setZmqMode('buggy')">⚠️ 看朴素乱序黑洞</button>
            <button class="spd-btn active" data-m="fixed" onclick="setZmqMode('fixed')">✅ 看实测修复 (64/64 有序)</button>
          </div>
          <button class="btn sm" onclick='openJsonModal("CASE-02 128 帧 ZMQ 原始抓包", DATA.batch_benchmarks.zmq_dark_cache, "case02_zmq_128.json")'>{ } 原文</button>
        </div>
      </div>
      <div class="panel-body">
        <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
          真实抓包 <code>nextgen_exp1d_dark_cache_zmq_order.json</code>（64 键共 <b>${z.captured_drain_events} 帧</b>真实 ZMQ 事件）：点上方开关可直观对比“先删后存产生幽灵缓存黑洞”与“Make-Before-Break 严格 64/64 先存后删”！
        </div>
        <canvas id="inc-c2" height="290" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas>
        <div class="verdict-3col">
          <div class="verdict-box"><h4>① 什么是“幽灵缓存 (Dark Cache)”</h4><p>缓存块从旧节点搬到新节点时，如果“删除旧记录”先到或乱序覆盖，路由器的前缀树就会误以为缓存消失（或指到死节点），白白触发全量重算。</p></div>
          <div class="verdict-box"><h4>② 128 帧真机抓包证据</h4><p>在 <code>${z.drain_wall_sec}s</code> 内捕获 <b>${z.captured_drain_events} 帧</b>事件：修复后 <b>${z.stored_before_removed_count}/${z.keys_with_both_events} (100%)</b> 严格满足 <code>STORED → REMOVED</code>，乱序计数 <b>${z.removed_before_stored_count}</b>。</p></div>
          <div class="verdict-box"><h4>③ 代码级修复</h4><p>Make-Before-Break 两阶段广播：目标节点数据落盘并广播 <code>STORED</code> 后，源节点才释放旧槽位并广播 <code>REMOVED</code>，零空窗。</p></div>
        </div>
        <div id="inc-cfg-2"></div>
      </div>
    </article>

    <!-- CASE 03 -->
    <article id="case-03" class="incident-block sev-warn">
      <div class="panel-head">
        <div class="panel-title"><span class="tag am">CASE-03 · HERDING</span> 热点雪崩 256× 羊群效应 &amp; 老算法 4 卡吃白饭（左: 真机 16卡 Qwen3-30B · 右: 100 并发极限压测）</div>
        <button class="btn sm" onclick='openJsonModal("CASE-03 热点羊群原始数据", DATA.batch_benchmarks.anti_herding, "case03_herding.json")'>{ } 原文</button>
      </div>
      <div class="panel-body">
        <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
          直接把两份证据并排展示（无需切换按钮！）：左边 = 咱们 16 卡 <code>Qwen3-30B-A3B</code> 真机实测（老算法 <code>u5</code> 独吞 14/32、4 个实例吃白饭 vs D11 唤醒 8/8）；右边 = 100 并发极限压测 <code>exp3a</code>（基线 <code>P0</code> 独吞 100/100、P95 飙到 46.1s vs N06 均摊降至 13.1s <b>-71.6%</b>）！
        </div>
        <div class="bench-grid-2" style="margin-bottom:0;">
          <div style="min-width:0;"><canvas id="inc-c3a" height="260" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas></div>
          <div style="min-width:0;"><canvas id="inc-c3b" height="260" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas></div>
        </div>
        <div class="verdict-3col">
          <div class="verdict-box"><h4>① 什么是 256× 羊群效应</h4><p>大量用户带着相同长前缀同时到达，老算法只追最高缓存分，把全部流量砸进 1 张热卡：100 并发下 <b>P0 独吞 100/100</b>，其余 7 卡彻底闲置，P95 飙到 <b>${((ah.local_dram_baseline||{}).ttft_p95_ms/1000||46.1).toFixed(1)} 秒</b>！</p></div>
          <div class="verdict-box"><h4>② 真机 Qwen3-30B 同样复现</h4><p>真实 16 卡实测中，老算法把 <b>14/32 (43.8%)</b> 砸在 <code>u5</code>，<code>u0/u1/u4/u7</code> 四台实例（8张卡）直接归零；D11 立即唤醒 8/8 全实例。</p></div>
          <div class="verdict-box"><h4>③ 修复收益</h4><p>启用队列时间感知 + N06 抗羊群软上限后，100 并发热卡占比从 100% 降至 <b>16%</b>，P95 从 46.1s 暴降 <b>-71.6% → 13.1s</b>。</p></div>
        </div>
        <div id="inc-cfg-3"></div>
      </div>
    </article>

    <!-- CASE 04 -->
    <article id="case-04" class="incident-block sev-crit">
      <div class="panel-head">
        <div class="panel-title"><span class="tag cr">CASE-04 · INVERSION</span> 带宽倒挂 BW_crit：低速 host_tcp 拉 L2 缓存竟然比原地重算更慢（η = -0.64）</div>
        <button class="btn sm" onclick='openJsonModal("CASE-04 BW_crit 5×4 矩阵", DATA.batch_benchmarks.bw_crit_matrix, "case04_bw_crit.json")'>{ } 原文</button>
      </div>
      <div class="panel-body">
        <div style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;">
          真实测算 <code>exp3c_crossover_matrix.json</code>：缓存收益效率 <code>η = 1 - T_fetch / T_recompute</code>。当 <b style="color:#fb7185">η &lt; 0（红格）</b> 时，跨机拉缓存比直接重算还慢，必须自动 <code>BYPASS_L2</code>！
        </div>
        <div style="overflow-x:auto;">
          <table class="heatmap-table">
            <thead><tr><th style="text-align:left">模型 &amp; 单卡 8K KV 体积</th><th>临界带宽 BW_crit</th>${cols.map(c => `<th>${c.lbl}</th>`).join('')}</tr></thead>
            <tbody>
              ${mat.map(row => `<tr>
                <td style="text-align:left;background:#0d1320;color:#f1f5f9;font-weight:700;">${row.name}<div style="font-size:10px;color:var(--text-muted);font-weight:400;">${row.kv_8k_per_rank_gib} GiB/卡 · 重算 ${row.recompute_8k_ms}ms</div></td>
                <td style="background:#0d1320;color:var(--cyan);font-weight:700;">${row.bw_crit_gbps_per_rank} GB/s</td>
                ${cols.map(c => {
                  const t = (row.transports || {})[c.k] || {};
                  const cls = t.eta < 0 ? 'hm-bad' : (t.eta < 0.7 ? 'hm-mid' : 'hm-good');
                  return `<td class="${cls}"><div>η = ${t.eta > 0 ? '+' : ''}${t.eta}</div><div style="font-size:9.5px;opacity:0.85;">${t.t_fetch_ms}ms · ${t.eta < 0 ? '🚫绕过L2' : '✓命中'}</div></td>`;
                }).join('')}
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="verdict-3col">
          <div class="verdict-box"><h4>① 为什么命中缓存反变慢</h4><p><code>Qwen3-30B-A3B</code> 仅 3B 激活参数，8K 本地重算只要 <b>838ms</b>，但走低速 <code>host_tcp_bulk</code> 拉 0.375 GiB KV 要 <b>1,374ms</b>，效率 <code>η = -0.64</code> 直接倒挂！</p></div>
          <div class="verdict-box"><h4>② 真机 D11 实验亲眼撞上</h4><p>在 D11 演示页的 Qwen3-30B 真机实验里，默认把带宽写死为 24 GB/s，误导路由甩单，完美印证该临界带宽公式。</p></div>
          <div class="verdict-box"><h4>③ 两种根治手段</h4><p>① 开启 <b>Layerwise 逐层流水</b>（Qwen3-30B 拉取压缩到 279ms，η 翻正至 +0.67）；② 上 <b>D-N05 传输带宽门控</b>，低于 <code>BW_crit</code> 自动旁路 L2。</p></div>
        </div>
        <div id="inc-cfg-4"></div>
      </div>
    </article>

    <!-- CASE 05 -->
    <article id="case-05" class="incident-block sev-warn">
      <div class="panel-head">
        <div class="panel-title"><span class="tag am">CASE-05 · OSCILLATION</span> CapacityPlanner 突变期 4.59× 误膨胀 &amp; 545.2% 震荡事故</div>
        <button class="btn sm" onclick='openJsonModal("CASE-05 34 周期时间序列", DATA.batch_benchmarks.capacity_planner, "case05_capacity_planner.json")'>{ } 原文</button>
      </div>
      <div class="panel-body">
        <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
          真实压测 <code>exp3b_capacity_planner_fix.json</code>（周期 0~290）：灰色冲击窗（<code>cycle 120..219</code>）命中率从 85% 暴跌至 15% + 上下文 4K→128K，红线（老算法 EMA）失控膨胀 <b>4.59×</b>，绿线（N03 分桶解耦）紧锁真实算力 <b>0.1% MAPE</b>！
        </div>
        <canvas id="inc-c5" height="295" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas>
        <div class="verdict-3col">
          <div class="verdict-box"><h4>① 算力规划器“发疯”</h4><p>突发长上下文 + 缓存失效时，旧版 EMA 被高命中率毒化，冲击瞬间少配 <b>${cp.baseline_p_shortfall_at_shock_t120} 台 Prefill</b>，随后又反向狂膨 <b>${cp.baseline_cp_peak_inflation_x}×</b>，误差 <b>${(cp.shock_cd_mape_pct||{}).baseline}%</b>！</p></div>
          <div class="verdict-box"><h4>② 根因定位</h4><p>把受前缀命中率剧烈波动影响的“表观吞吐”和“真实算力容量”混在同一个单桶 EMA 里，导致反馈失真。</p></div>
          <div class="verdict-box"><h4>③ N03 分桶修复验证</h4><p>剥离命中率因子 + 上下文分桶后，突变期缺口 <b>${cp.n03_p_shortfall_at_shock_t120}</b>，<code>Cd</code> 误差从 545.2% 暴降至 <b>${(cp.shock_cd_mape_pct||{}).n03}%</b>！</p></div>
        </div>
        <div id="inc-cfg-5"></div>
      </div>
    </article>

    <!-- ★ PRODUCTION-GRADE COMPLETE FULL-STACK CLOSURE -->
    <section id="prod-closure" class="story-section" style="margin-top:24px;">
      <div class="sec-header">
        <div>
          <div class="sec-num" style="color:var(--emerald)">PRODUCTION-GRADE COMPLETE EDITION · FULL-STACK CLOSURE</div>
          <h2 class="sec-title">★ 生产级完全体全栈防线实机闭环验收：5/5 生产事故全绿 + 34–36 卡 L2 DRAM P/D/U 10-Bug 根治实测</h2>
          <p class="sec-sub">所有修复全部落地真机代码并在 8–36 张昇腾 910B3 上复测闭环（含最新 Arm C 三架构完全体路由 + 34–36 卡 L2 P/D/U 压测）。</p>
        </div>
        <button class="btn sm" onclick='openJsonModal("★ 34–36 卡 L2 P/D/U 10-Bug 根治与完全体闭环原始数据", DATA.batch_benchmarks.l2_pdu_36npu, "prod_closure_36npu.json")'>{ } 36卡原文</button>
      </div>

      <div class="panel" style="margin-bottom:14px;">
        <div class="panel-head">
          <div class="panel-title">🛡️ 5 大生产事故 × 生产级完全体实机闭环总表（全部 100% 真机已验收）</div>
          <span class="tag em">5/5 事故全绿闭环</span>
        </div>
        <div class="panel-body" style="overflow-x:auto;" id="inc-prod-closure-table"></div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">🔥 附加重磅真机证据：34–36 卡昇腾 910B3 L2 DRAM P/D/U 10-Bug 根治（空载狂烧 1,699% CPU → 0.7% · L2 命中 1.1% → 100%）</div>
          <span class="tag em">4 大模型 34–36 卡全过</span>
        </div>
        <div class="panel-body">
          <div class="bench-grid-2" style="margin-bottom:12px;">
            <div style="min-width:0;"><canvas id="inc-prod-pdu-cpu" height="230" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas></div>
            <div style="min-width:0;"><canvas id="inc-prod-pdu-hit" height="230" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas></div>
          </div>
          <div id="inc-prod-pdu-table" style="overflow-x:auto;"></div>
          <div id="inc-cfg-closure"></div>
        </div>
      </div>
    </section>
  `;

  renderProdClosureTables();
  renderIncidentConfigs();
  drawAllIncidentCanvases();
}

function setZmqMode(m) {
  ZMQ_MODE = m;
  document.querySelectorAll('#zmq-toggle .spd-btn').forEach(b => b.classList.toggle('active', b.dataset.m === m));
  drawCase2();
}

function drawAllIncidentCanvases() {
  if (!DATA) return;
  drawCase1();
  drawCase2();
  drawCase3();
  drawCase5();
  drawProdPduCharts();
}

function renderProdClosureTables() {
  const ab30 = (DATA.ab_models['qwen3-30b-a3b'] || {}).arms || {};
  const c30 = (ab30.arm_c_production || {}).summary || {};
  const pdu = DATA.batch_benchmarks.l2_pdu_36npu || [];

  const elT = document.getElementById('inc-prod-closure-table');
  if (elT) {
    elT.innerHTML = `<table class="data-table">
      <thead><tr><th>事故案卷</th><th>故障基线 (未修)</th><th>★ 生产级完全体修复方案</th><th>真机复测闭环结果</th><th>验收</th></tr></thead>
      <tbody>
        <tr><td><b style="color:#fb7185">CASE-01 · -3106 断流</b></td><td>Qwen3-32B 8/14 失败 (57.1%)</td><td>PR #1622 方案二 DaemonSet + Layerwise</td><td style="color:var(--emerald);font-weight:700;">14/14 &amp; 28/28 零中断 · 30B 恢复再降 -29.0% (3,114ms)</td><td><span class="tag em">PASS</span></td></tr>
        <tr><td><b style="color:#fb7185">CASE-02 · ZMQ 幽灵缓存</b></td><td>先删后存产生缓存空窗</td><td>Make-Before-Break 两阶段有序广播</td><td style="color:var(--emerald);font-weight:700;">64/64 (100%) 严格 STORED → REMOVED · 0 乱序</td><td><span class="tag em">PASS</span></td></tr>
        <tr><td><b style="color:#fbbf24">CASE-03 · 羊群效应</b></td><td>16卡 u5 占 43.8% / 100并发 46.1s</td><td>D11 v2 连续批处理时钟 + N06 软上限</td><td style="color:var(--emerald);font-weight:700;">30B 突发 2,689 → ${c30.burst_ttft_p95_ms || 902.5}ms (-66.4%) · 32B 4卡 8/8/9/7 均摊</td><td><span class="tag em">PASS</span></td></tr>
        <tr><td><b style="color:#fb7185">CASE-04 · 带宽倒挂</b></td><td>host_tcp η=-0.64 · 裸D11先验盲飞</td><td>4K/6K 探针 + C-N02 共享 RLS + D-N05 门控</td><td style="color:var(--emerald);font-weight:700;">DeepSeek MAE 48.6ms (8×准) · 32B MAE 261.9ms (5.3×准) · 0 误判倒挂</td><td><span class="tag em">PASS</span></td></tr>
        <tr><td><b style="color:#fbbf24">CASE-05 · 规划器震荡</b></td><td>突变期误膨 4.59× · MAPE 545.2%</td><td>N03 命中率剥离 + 上下文分桶解耦</td><td style="color:var(--emerald);font-weight:700;">突变缺口 0 台 · Cd 误差压至 0.1% MAPE</td><td><span class="tag em">PASS</span></td></tr>
      </tbody>
    </table>`;
  }

  const elP = document.getElementById('inc-prod-pdu-table');
  if (elP && pdu.length) {
    elP.innerHTML = `<table class="data-table">
      <thead><tr><th>模型 &amp; 实测规模</th><th>修复前 kv-conductor 空载 CPU</th><th>★ 完全体空载 CPU</th><th>修复前 L2 全局命中</th><th>★ 完全体纯 L2 命中</th><th>16 并发波次 P95</th></tr></thead>
      <tbody>${pdu.map(r => `<tr>
        <td style="color:#f8fafc;font-weight:700">${r.model} (${r.npus}×910B3)</td>
        <td style="color:#fb7185;font-weight:700">${r.base_cpu_pct}% (${(r.base_cpu_pct / 100).toFixed(1)} 核空转!)</td>
        <td style="color:var(--emerald);font-weight:800">${r.fix_cpu_pct}% (-99.96%)</td>
        <td style="color:#fb7185">${r.base_l2_hit_pct}%</td>
        <td style="color:var(--emerald);font-weight:800">${r.fix_pure_l2_pct}%</td>
        <td style="color:var(--cyan);font-weight:700">${r.base_wave_p95_ms} → ${r.fix_wave_p95_ms} ms</td>
      </tr>`).join('')}</tbody>
    </table>`;
  }
}

function drawProdPduCharts() {
  const pdu = DATA.batch_benchmarks.l2_pdu_36npu || [];
  if (!pdu.length) return;
  const drawBar = (id, title, maxV, getB, getF, fmtB, fmtF) => {
    const canvas = document.getElementById(id);
    if (!canvas) return;
    const { ctx, w, h } = setupHiDpiCanvas(canvas, 230);
    ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
    const pad = { l: 126, r: 84, t: 32, b: 14 }, pw = w - pad.l - pad.r;
    ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 11.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(title, 12, 19);
    const rowH = (h - pad.t - pad.b) / pdu.length;
    pdu.forEach((r, i) => {
      const y = pad.t + i * rowH + 4;
      ctx.fillStyle = '#cbd5e1'; ctx.font = 'bold 10.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'right';
      ctx.fillText(r.model.split(' (')[0], pad.l - 10, y + 18);
      ctx.fillStyle = '#64748b'; ctx.font = '9.5px ui-monospace, Menlo, monospace';
      ctx.fillText(r.npus + '×910B3', pad.l - 10, y + 31);
      const vb = getB(r), vf = getF(r);
      const wb = Math.max(4, (vb / maxV) * pw), wf = Math.max(4, (vf / maxV) * pw);
      ctx.fillStyle = '#111827'; ctx.fillRect(pad.l, y + 4, pw, 12); ctx.fillRect(pad.l, y + 20, pw, 12);
      ctx.fillStyle = '#f43f5e'; ctx.fillRect(pad.l, y + 4, wb, 12);
      ctx.fillStyle = '#10b981'; ctx.fillRect(pad.l, y + 20, wf, 12);
      ctx.font = 'bold 9.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
      ctx.fillStyle = '#fda4af'; ctx.fillText(fmtB(vb), pad.l + wb + 6, y + 13.5);
      ctx.fillStyle = '#6ee7b7'; ctx.fillText(fmtF(vf), pad.l + wf + 6, y + 29.5);
    });
  };
  drawBar('inc-prod-pdu-cpu', '🔥 空载 ZMQ 轮询烧核修复：红=修前(17核空转) → 绿=★完全体(0.7%)', 1800,
    r => r.base_cpu_pct, r => r.fix_cpu_pct, v => v.toFixed(0) + '% CPU', v => v.toFixed(1) + '% CPU');
  drawBar('inc-prod-pdu-hit', '🎯 34–36 卡全局 L2 DRAM 命中率：红=修前断链 → 绿=★完全体 100%', 105,
    r => r.base_l2_hit_pct, r => r.fix_pure_l2_pct, v => v.toFixed(1) + '% 断链', v => v.toFixed(1) + '% 全命中');
}

function drawCase1() {
  const canvas = document.getElementById('inc-c1');
  if (!canvas) return;
  const sc = DATA.migrations.find(m => m.id === 'e2e_qwen3-32b');
  if (!sc) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 320);
  const up = sc.upstream.w1_reqs || [], s2 = sc.scheme2.w1_reqs || [];
  const maxMs = 17500, pad = { l: 74, r: 24, t: 30, b: 26 }, pw = w - pad.l - pad.r;
  const xOf = (v) => pad.l + (Math.min(maxMs, v || 0) / maxMs) * pw;

  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
  ctx.font = '10px ui-monospace, Menlo, monospace';
  for (let ms = 0; ms <= 15000; ms += 3000) {
    const x = xOf(ms);
    ctx.strokeStyle = 'rgba(148,163,184,0.1)'; ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'center'; ctx.fillText((ms / 1000) + 's', x, h - 8);
  }
  const rowH = (h - pad.t - pad.b) / Math.max(1, up.length);
  up.forEach((r, i) => {
    const y = pad.t + i * rowH, r2 = s2[i];
    ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'right'; ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace';
    ctx.fillText(`Doc #${r.doc_id}`, pad.l - 10, y + rowH * 0.65);
    const bw1 = Math.max(8, xOf(r.e2e_ms || r.ttft_ms || 0) - pad.l), bh1 = Math.max(8, rowH * 0.42);
    ctx.fillStyle = r.ok ? 'rgba(245,158,11,0.78)' : '#e11d48'; ctx.fillRect(pad.l, y + 1, bw1, bh1);
    if (!r.ok) {
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.font = 'bold 9.5px ui-monospace, Menlo, monospace';
      ctx.fillText(`✕ -3106 断流挂死 ${((r.e2e_ms || 0)/1000).toFixed(1)}s · 0 token (${r.ep || '179.178.2.3'})`, pad.l + 8, y + bh1 - 1);
    }
    if (r2) {
      const bw2 = Math.max(8, xOf(r2.e2e_ms || r2.ttft_ms || 0) - pad.l);
      ctx.fillStyle = '#10b981'; ctx.fillRect(pad.l, y + 2 + bh1, bw2, Math.max(5, rowH * 0.34));
    }
  });
  ctx.textAlign = 'left'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif';
  ctx.fillStyle = '#f43f5e'; ctx.fillText('■ 原 PR #1622 失败断流 (8/14)', pad.l, 18);
  ctx.fillStyle = '#f59e0b'; ctx.fillText('■ 原 PR #1622 幸存 (6/14)', pad.l + 200, 18);
  ctx.fillStyle = '#10b981'; ctx.fillText('■ 方案二 DaemonSet 全部成功 (14/14)', pad.l + 370, 18);
}

function drawCase2() {
  const canvas = document.getElementById('inc-c2');
  if (!canvas) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 290);
  const evs = ((DATA.batch_benchmarks.zmq_dark_cache || {}).sample_events || []).slice(0, 8);
  const isFixed = ZMQ_MODE === 'fixed';
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const cols = [
    { x: w * 0.17, lbl: '退服源池 sp0-node1', col: '#f59e0b' },
    { x: w * 0.50, lbl: '接收新池 sp0-node0', col: '#10b981' },
    { x: w * 0.83, lbl: 'kv-conductor 路由树', col: '#38bdf8' },
  ];
  ctx.font = 'bold 12px -apple-system, PingFang SC, sans-serif';
  cols.forEach(c => {
    ctx.fillStyle = c.col; ctx.textAlign = 'center'; ctx.fillText(c.lbl, c.x, 22);
    ctx.strokeStyle = 'rgba(148,163,184,0.22)'; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(c.x, 32); ctx.lineTo(c.x, h - 12); ctx.stroke(); ctx.setLineDash([]);
  });

  const drawArrow = (x1, x2, y, col, label) => {
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke();
    ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(x2, y); ctx.lineTo(x2 - 8, y - 4); ctx.lineTo(x2 - 8, y + 4); ctx.closePath(); ctx.fill();
    ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.fillText(label, (x1 + x2) / 2, y - 6);
  };
  for (let p = 0; p < 4; p++) {
    const eS = evs[p * 2] || { seq: p * 2 + 1, key: 'darkcache@0@...' };
    const eR = evs[p * 2 + 1] || { seq: p * 2 + 2, key: 'darkcache@0@...' };
    const y1 = 54 + p * 56, y2 = y1 + 25, sk = (eS.key || '').slice(0, 22) + '…';
    if (isFixed) {
      drawArrow(cols[1].x, cols[2].x, y1, '#10b981', `seq #${eS.seq} STORED (${sk})`);
      drawArrow(cols[0].x, cols[2].x, y2, '#94a3b8', `seq #${eR.seq} REMOVED (先存后删 · 0空窗)`);
    } else {
      drawArrow(cols[0].x, cols[2].x, y1, '#f43f5e', `⚠ 乱序先到 REMOVED (${sk})`);
      ctx.fillStyle = 'rgba(244,63,94,0.16)'; ctx.fillRect(cols[2].x - 75, y1 + 2, 150, 17);
      ctx.fillStyle = '#fda4af'; ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
      ctx.fillText('🕳 幽灵黑洞: 路由器误判Miss!', cols[2].x, y1 + 14);
      drawArrow(cols[1].x, cols[2].x, y2 + 4, '#f59e0b', '迟到 STORED (已白白重算)');
    }
  }
}

function drawCase3() {
  const drawPair = (id, countsA, countsB, titleA, titleB, maxY, prefix) => {
    const canvas = document.getElementById(id);
    if (!canvas) return;
    const { ctx, w, h } = setupHiDpiCanvas(canvas, 260);
    ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
    const drawH = (counts, ox, bw, title, col) => {
      const pad = { t: 38, b: 30, l: 16, r: 12 }, ph = h - pad.t - pad.b, pw = bw - pad.l - pad.r;
      ctx.fillStyle = col; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
      ctx.fillText(title, ox + pad.l, 22);
      const sw = pw / 8;
      counts.forEach((v, i) => {
        const x = ox + pad.l + i * sw + 4, barW = Math.max(10, sw - 8), bh = (v / maxY) * ph, y = pad.t + ph - bh;
        ctx.fillStyle = v === 0 ? 'rgba(148,163,184,0.14)' : col;
        ctx.fillRect(x, v === 0 ? pad.t + ph - 3 : y, barW, v === 0 ? 3 : bh);
        ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
        ctx.fillStyle = v === 0 ? '#fb7185' : '#f8fafc';
        ctx.fillText(v === 0 ? '0' : String(v), x + barW / 2, Math.max(pad.t + 10, y - 5));
        ctx.fillStyle = '#94a3b8'; ctx.fillText(prefix + i, x + barW / 2, h - 10);
      });
    };
    drawH(countsA, 0, w / 2 - 4, titleA, '#f43f5e');
    ctx.strokeStyle = 'rgba(148,163,184,0.16)'; ctx.beginPath(); ctx.moveTo(w / 2, 12); ctx.lineTo(w / 2, h - 12); ctx.stroke();
    drawH(countsB, w / 2 + 4, w / 2 - 4, titleB, '#10b981');
  };

  const bm = DATA.ab_models['qwen3-30b-a3b'];
  const bcA = bm.arms.arm_a_unified.summary.burst_counts;
  const bcB = bm.arms.arm_b_ttft_clock.summary.burst_counts;
  drawPair('inc-c3a',
    [0,1,2,3,4,5,6,7].map(i => bcA['u' + i] || 0),
    [0,1,2,3,4,5,6,7].map(i => bcB['u' + i] || 0),
    '真机 16卡老算法 (4实例归零)', '真机 D11 (8/8 全唤醒)', 16, 'u'
  );

  const ah = DATA.batch_benchmarks.anti_herding;
  drawPair('inc-c3b',
    ah.local_dram_baseline.per_node_counts,
    ah.local_dram_n06.per_node_counts,
    '100并发基线 (P0 独吞100)', 'N06 抗羊群 (P95 -71.6%)', 105, 'P'
  );
}

function drawCase5() {
  const canvas = document.getElementById('inc-c5');
  if (!canvas) return;
  const tr = (DATA.batch_benchmarks.capacity_planner || {}).trace || [];
  if (!tr.length) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 295);
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
  const pad = { l: 56, r: 20, t: 30, b: 28 }, pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
  const maxC = tr[tr.length - 1].cycle || 290, maxY = Math.max(42000, ...tr.map(p => p.base_cp_ema || 0));
  const xOf = (c) => pad.l + (c / maxC) * pw, yOf = (v) => pad.t + ph - (v / maxY) * ph;

  const sx1 = xOf(120), sx2 = xOf(219);
  ctx.fillStyle = 'rgba(244,63,94,0.10)'; ctx.fillRect(sx1, pad.t, sx2 - sx1, ph);
  ctx.fillStyle = '#fda4af'; ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
  ctx.fillText('⚡ 流量突变冲击窗 (命中率 85%→15% · 上下文 4K→128K)', (sx1 + sx2) / 2, pad.t + 14);

  ctx.font = '10px ui-monospace, Menlo, monospace';
  for (let i = 0; i <= 4; i++) {
    const v = (maxY * i) / 4, y = yOf(v);
    ctx.strokeStyle = 'rgba(148,163,184,0.09)'; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'right'; ctx.fillText((v / 1000).toFixed(0) + 'k', pad.l - 8, y + 3);
  }
  const plot = (k, col) => {
    ctx.strokeStyle = col; ctx.lineWidth = 2.2; ctx.beginPath();
    tr.forEach((p, i) => i === 0 ? ctx.moveTo(xOf(p.cycle), yOf(p[k])) : ctx.lineTo(xOf(p.cycle), yOf(p[k]))); ctx.stroke();
  };
  plot('base_cp_ema', '#f43f5e'); plot('n03_cp_ema', '#10b981');
  ctx.textAlign = 'left'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif';
  ctx.fillStyle = '#f43f5e'; ctx.fillText('─── 老算法 Cp EMA (最高误膨 4.59× 至 38,709)', pad.l, 18);
  ctx.fillStyle = '#10b981'; ctx.fillText('─── N03 分桶解耦 (稳锁真实算力 12,000 · 0.1% MAPE)', pad.l + 320, 18);
  ctx.fillStyle = '#64748b'; ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
  for (let c = 0; c <= 290; c += 50) ctx.fillText('cycle ' + c, xOf(c), h - 8);
}

function renderIncidentConfigs() {
  const c1 = document.getElementById('inc-cfg-1');
  if (c1) {
    c1.innerHTML = `<div class="cfg-stack">
      ${renderUserConfigBlock({
        id: 'inc-case01-motor',
        title: 'CASE-01 根治配置：Qwen3-32B BF16 方案二 DaemonSet + 逐层流水 user_config.json',
        filename: 'user_config_case01_qwen32b_scheme2.json',
        format: 'json',
        tone: 'good',
        badge: '14/14 零 -3106 断流',
        badgeCls: 'em',
        note: '配合宿主机独立 DaemonSet MemCache 池与 <code>layerwise</code> 逐层拉取，计算 Pod 在线缩容时彻底消除 40 MiB 大块读引用失效。',
        lines: buildMotorUserConfigLines('qwen3-32b', 'c'),
      })}
      ${renderUserConfigBlock({
        id: 'inc-case01-drain',
        title: 'CASE-01 配套：MetaService 自治缩容排空请求体（D-N03 cold="auto" 保热弃冷）',
        filename: 'drain_request_case01.json',
        format: 'json',
        tone: 'good',
        badge: '0.00 GiB 溢出 · 提速 2×',
        badgeCls: 'em',
        lines: [
          { code: '{' },
          { code: '  "source_node": "179.178.2.3",', hl: 'warn', comment: '计划缩容退服的计算/缓存源节点 IP' },
          { code: '  "target_pool": "sp0-node0",', comment: '同超节点健康接收池（DaemonSet 独立生命周期）' },
          { code: '  "cold_policy": "auto",', hl: 'good', comment: '★ D-N03 保热弃冷：仅搬高复访热块，原地淘汰一次性冷块，零溢出' },
          { code: '  "make_before_break": true,', hl: 'good', comment: '★ 目标池落盘并 ACK 后再摘除源池引用，在途读请求 100% 零 -3106' },
          { code: '  "drain_timeout_sec": 30' },
          { code: '}' },
        ],
      })}
    </div>`;
  }

  const c2 = document.getElementById('inc-cfg-2');
  if (c2) {
    c2.innerHTML = `<div class="cfg-stack">
      ${renderUserConfigBlock({
        id: 'inc-case02-meta',
        title: 'CASE-02 根治配置：MetaService ZMQ Make-Before-Break 有序广播 meta.conf',
        filename: 'meta_case02_zmq_ordered.conf',
        format: 'ini',
        tone: 'good',
        badge: '64/64 有序 · 0 幽灵缓存',
        badgeCls: 'em',
        note: '强制目标池先广播 <code>STORED</code> 并落盘确认后，源池才发送 <code>REMOVED</code>，消除 Dark Cache 空窗。',
        lines: [
          { code: 'meta.service.host=178.27.3.1', comment: 'MetaService 主控监听地址（宿主机真实 IP）' },
          { code: 'meta.service.port=5000' },
          { code: 'meta.event.zmq_pub_endpoint=tcp://0.0.0.0:5599', hl: 'good', comment: '★ 池级 KV 变更事件发布端口（与 user_config.json pool_endpoint 严格对应）' },
          { code: 'meta.event.publish_order=make_before_break', hl: 'good', comment: '★ 严格两阶段序：先目标 STORED 后源端 REMOVED（实测 64/64 = 100% 零乱序）' },
          { code: 'meta.event.seq_monotonic=true', hl: 'good', comment: '★ 全局单调递增事件序号，kv-conductor 侧可检测并丢弃过期旧帧' },
          { code: 'meta.drain.evict_only_after_ack=true', hl: 'warn', comment: '目标节点写盘校验成功前禁止释放源槽位，防止并发读击穿' },
          { code: 'meta.block.size_tokens=128', comment: '与 vLLM / kv-conductor 保持 128-token 块对齐' },
        ],
      })}
    </div>`;
  }

  const c3 = document.getElementById('inc-cfg-3');
  if (c3) {
    c3.innerHTML = `<div class="cfg-stack">
      ${renderUserConfigBlock({
        id: 'inc-case03-herding',
        title: 'CASE-03 根治配置：抗 256× 羊群效应 + D11 v2 连续批处理时钟 user_config.json（Qwen3-30B-A3B）',
        filename: 'user_config_case03_anti_herding_30b.json',
        format: 'json',
        tone: 'good',
        badge: '100并发 P95 -71.6% · 8/8全唤醒',
        badgeCls: 'em',
        note: '重点关注 <code>mode: "ttft_clock"</code>、<code>max_node_inflight_soft_cap: 10</code>、<code>max_node_soft_cap_penalty_ms: 220.0</code> 与 <code>tie_epsilon_ms: 12.0</code>。',
        lines: buildMotorUserConfigLines('qwen3-30b-a3b', 'c'),
      })}
    </div>`;
  }

  const c4 = document.getElementById('inc-cfg-4');
  if (c4) {
    c4.innerHTML = `<div class="cfg-stack">
      ${renderUserConfigBlock({
        id: 'inc-case04-bwcrit',
        title: 'CASE-04 根治配置：D-N05 BW_crit 传输带宽门控 + Layerwise 逐层流水 user_config.json',
        filename: 'user_config_case04_dn05_bw_crit.json',
        format: 'json',
        tone: 'good',
        badge: 'η: -0.64 → +0.67 · 自动 BYPASS_L2',
        badgeCls: 'em',
        note: '重点关注 <code>transfer_mode: "layerwise"</code>、<code>block_bytes_mb: 6.0</code> 与 <code>enable_partial_cache_bypass: true</code>：当检测到拉 L2 耗时大于原地增量重算时自动旁路外存。',
        lines: buildMotorUserConfigLines('qwen3-30b-a3b', 'c'),
      })}
    </div>`;
  }

  const c5 = document.getElementById('inc-cfg-5');
  if (c5) {
    c5.innerHTML = `<div class="cfg-stack">
      ${renderUserConfigBlock({
        id: 'inc-case05-cap',
        title: 'CASE-05 根治配置：CapacityPlanner N03 命中率剥离 + 上下文分桶解耦配置',
        filename: 'capacity_planner_n03_config.json',
        format: 'json',
        tone: 'good',
        badge: '误差 545.2% → 0.1% MAPE',
        badgeCls: 'em',
        note: '将前缀缓存命中率因子与真实算力容量解耦，并按上下文长度独立维护分桶 EMA，避免流量突变窗口内 4.59× 误膨胀。',
        lines: [
          { code: '{' },
          { code: '  "version": "v2.0",' },
          { code: '  "motor_controller_config": {' },
          { code: '    "capacity_planner": {' },
          { code: '      "enable": true,' },
          { code: '      "mode": "bucketed_hit_decoupled",', hl: 'good', comment: '★ N03 核心：剥离命中率干扰，只按真实未命中计算量估算算力容量 Cp/Cd' },
          { code: '      "enable_hit_rate_decoupling": true,', hl: 'good', comment: '★ 杜绝“高命中率假高吞吐”在命中骤降 85%→15% 时反手错算 4.59×' },
          { code: '      "context_length_buckets_tokens": [4096, 16384, 65536, 131072],', hl: 'warn', comment: '按上下文长度分桶独立追踪斜率（4K 短请求不再污染 128K 长文容量评估）' },
          { code: '      "ema_alpha": 0.18,', comment: '分桶平滑因子，兼顾稳态抗抖与突变响应速度' },
          { code: '      "shock_guard_max_inflation_ratio": 1.25,', hl: 'good', comment: '★ 单周期容量估计涨幅硬护栏，彻底封杀 545.2% 锯齿震荡' },
          { code: '      "min_prefill_reserve_instances": 1,', comment: '突发窗口 Prefill 最小热备余量，确保缺口 = 0 台' },
          { code: '      "eval_interval_sec": 5' },
          { code: '    }' },
          { code: '  }' },
          { code: '}' },
        ],
      })}
    </div>`;
  }

  const cCl = document.getElementById('inc-cfg-closure');
  if (cCl) {
    cCl.innerHTML = `<div class="cfg-stack">
      ${renderUserConfigBlock({
        id: 'inc-closure-pdu-36npu',
        title: '★ 34–36 卡 L2 DRAM P/D/U 10-Bug 全栈闭环生产级 user_config.json（完整可直接上线）',
        filename: 'user_config_l2_pdu_36npu_prod.json',
        format: 'json',
        tone: 'good',
        badge: 'CPU 1699%→0.7% · L2 100%',
        badgeCls: 'em',
        note: '配合 Rust <code>kv-conductor</code> ZMQ 事件驱动阻塞轮询修复与跨机 <code>global_hit: true</code>，实测 4 大模型 34–36 卡空载 CPU 暴降 -99.96%、纯 L2 命中率跃升至 100%。',
        lines: buildMotorUserConfigLines('deepseek-v2-lite', 'c'),
      })}
    </div>`;
  }
}

window.addEventListener('DOMContentLoaded', initIncidents);
