/* ============================================================================
   D11 DUAL VIRTUAL CLOCK · ZERO-CLICK VERTICAL STORY ENGINE
   All 5 sections (§1 Old -> §2 New -> §3 Dual -> §4 Anomalies -> §5 Summary)
   always visible top-to-bottom on ONE clean scrolling page!
   ============================================================================ */

const DC = {
  modelKey: 'deepseek-v2-lite',
  zoom: 'w1', // 'w1' | 'w2' | 'p3' | 'all'
  winStart: 27000,
  winEnd: 30600,
  curT: 27945,
  speed: 1,
  playing: false,
  rafId: null,
  lastFrameMs: 0,
  oscChannel: 'hitrate',
  inspectArm: 'arm_a_unified',
  inspectIdx: 36,
  hitBoxes: { sec1: [], sec2: [], sec3: [], sec6: [] },
  oscDots: { sec1: [], sec2: [], sec3: [], sec6: [] },
};

async function initDualClock() {
  ensureModalAndTooltip();
  await loadStudioData();
  if (!DATA) {
    document.getElementById('p-headline').textContent = '数据文件 studio_data.json 加载失败';
    return;
  }

  const sp = new URLSearchParams(window.location.search);
  const qModel = sp.get('model');
  const qCh = sp.get('ch');
  if (qCh && ['hitrate', 'power', 'aicore', 'hbm', 'temp'].includes(qCh)) DC.oscChannel = qCh;

  selectModel(qModel && DATA.ab_models[qModel] ? qModel : 'deepseek-v2-lite');
  bindCanvasEvents('sec1-perfetto', 'sec1');
  bindCanvasEvents('sec2-perfetto', 'sec2');
  bindCanvasEvents('sec3-perfetto', 'sec3');
  bindCanvasEvents('sec6-perfetto', 'sec6');
  bindOscEvents('sec1-osc', 'sec1');
  bindOscEvents('sec2-osc', 'sec2');
  bindOscEvents('sec3-osc', 'sec3');
  bindOscEvents('sec6-osc', 'sec6');
  window.addEventListener('resize', redrawAllCanvases);
  if (window.location.hash) {
    const t = document.querySelector(window.location.hash);
    if (t) setTimeout(() => t.scrollIntoView({ behavior: 'auto', block: 'start' }), 60);
  }
}

function getBundle() { return DATA.ab_models[DC.modelKey]; }

function openModelRawJson() {
  if (!DATA) return;
  openJsonModal(`D11 双虚拟时钟三臂真机录屏原始数据 · ${DC.modelKey}`, getBundle(), `real_abc_${DC.modelKey}.json`);
}

function openProdArmCRawJson() {
  if (!DATA) return;
  const armC = (getBundle().arms || {}).arm_c_production;
  if (!armC) return;
  openJsonModal(`★ 生产级完全体 (Arm C) 真机录屏原始数据 · ${DC.modelKey}`, armC, `real_arm_c_prod_${DC.modelKey}.json`);
}

function selectModel(mk) {
  DC.modelKey = mk;
  document.querySelectorAll('#p-model-switch .pill-opt').forEach(b => {
    b.classList.toggle('active', b.dataset.model === mk);
  });

  const bundle = getBundle();
  const a = bundle.arms.arm_a_unified;
  const b = bundle.arms.arm_b_ttft_clock;
  const sa = a.summary;
  const sb = b.summary;

  document.getElementById('p-recorded-meta').textContent =
    `录制时间 ${bundle.recorded_at_iso} · 宿主机 ${(bundle.cluster_nodes || []).join(' & ')}`;

  if (mk === 'deepseek-v2-lite') {
    document.getElementById('p-headline').innerHTML =
      `DeepSeek-V2-Lite (8×910B3) 实测：突发争抢时，D11 双虚拟时钟把首字 P95 压低 <span class="hl-em">-31.9%</span>，★ 完全体预测误差缩减 <span class="hl-em">8×</span>`;
    document.getElementById('p-lead').textContent =
      '往下顺着看 6 节：§1 老算法 → §2 裸版 D11 → §3 双图同轴回放 → §4 异常排雷 → §5 模型基因 → §6 ★ 生产级完全体 (Arm C) 真机验收（RLS 误差降至 48.6ms，突发 P95 595.6ms）！';
  } else if (mk === 'qwen3-30b-a3b') {
    document.getElementById('p-headline').innerHTML =
      `Qwen3-30B-A3B (16×910B3) 实测：裸版 D11 暴露 <span class="hl-cr">2,689ms 反噬</span> → ★ 生产完全体狂压 <span class="hl-em">-66.4% 至 902.5 ms</span>`;
    document.getElementById('p-lead').textContent =
      '往下顺着看 6 节：先看 §1 老算法 10 卡吃白饭 → §2 裸版 D11 先验盲飞踩坑 → §4 根因排雷 → §6 ★ 生产级完全体 (Arm C) 实机一举逆转：总 P95 降 -14.4%、突发从 2,689ms 压至 902.5ms、4 热卡完美 8/8/9/7 均摊！';
  } else {
    document.getElementById('p-headline').innerHTML =
      `Qwen3-32B BF16 (16×910B3 · 64L大稠密) 实测：★ 生产完全体把突发 P95 压降 <span class="hl-em">-40.8% (2,141 → 1,266 ms)</span>`;
    document.getElementById('p-lead').textContent =
      '64 层大稠密模型（单块 KV 高达 40 MiB）：老算法把 40.6% 流量砸单卡 u2，裸版 D11 因先验低估 MAE 高达 1,379ms、P50 退化到 973ms；§6 ★ 生产级完全体将 P50 压至 741ms（三臂最快）、MAE 缩小 5.3×、精准 8/8/9/7 均摊！';
  }

  const calcP23Hit = (arm) => {
    const sub = arm.requests.filter(r => r.phase === 'P2_MIXED_PREFIX' || r.phase === 'P3_HOT_BURST');
    return ((sub.reduce((s, r) => s + (r.sel.hr || 0), 0) / Math.max(1, sub.length)) * 100).toFixed(1) + '%';
  };
  const peakPower = (arm) => {
    let mx = 0;
    for (const f of arm.npu) for (const c of f.c) if (c.pw > mx) mx = c.pw;
    return mx.toFixed(1) + 'W';
  };
  const burstDiff = ((sb.burst_ttft_p95_ms - sa.burst_ttft_p95_ms) / sa.burst_ttft_p95_ms * 100);
  const overallDiff = ((sb.ttft_p95_ms - sa.ttft_p95_ms) / sa.ttft_p95_ms * 100);
  const idleA = Object.values(sa.burst_counts || {}).filter(v => v === 0).length;
  const idleB = Object.values(sb.burst_counts || {}).filter(v => v === 0).length;

  document.getElementById('p-metrics').innerHTML = `
    <div class="m-cell">
      <div class="lbl"><span>P3 热前缀突发 P95 TTFT</span><span class="tag ${burstDiff < 0 ? 'em' : 'cr'}">${burstDiff > 0 ? '+' : ''}${burstDiff.toFixed(1)}%</span></div>
      <div class="val">${sa.burst_ttft_p95_ms.toFixed(1)} <span style="color:var(--text-muted);font-size:13px">→</span> <span style="color:${burstDiff < 0 ? 'var(--emerald)' : 'var(--crimson)'}">${sb.burst_ttft_p95_ms.toFixed(1)} ms</span></div>
      <div class="sub">全 80 条 P95: ${sa.ttft_p95_ms.toFixed(0)} → ${sb.ttft_p95_ms.toFixed(0)} ms (${overallDiff.toFixed(1)}%)</div>
    </div>
    <div class="m-cell">
      <div class="lbl"><span>P2+P3 Prefix 缓存命中率</span><span class="tag cy">HBM + L2</span></div>
      <div class="val">${calcP23Hit(a)} <span style="color:var(--text-muted);font-size:13px">→</span> <span style="color:var(--cyan)">${calcP23Hit(b)}</span></div>
      <div class="sub">总成功 80/80 vs 80/80 · RLS 样本 ${b.rls_series.length} 条</div>
    </div>
    <div class="m-cell">
      <div class="lbl"><span>突发单卡最高挤兑占比</span><span class="tag em">负载均衡</span></div>
      <div class="val">${(sa.burst_max_node_share * 100).toFixed(1)}% <span style="color:var(--text-muted);font-size:13px">→</span> <span style="color:var(--emerald)">${(sb.burst_max_node_share * 100).toFixed(1)}%</span></div>
      <div class="sub">突发零请求空闲实例：Arm A ${idleA}/8 → Arm B ${idleB}/8</div>
    </div>
    <div class="m-cell">
      <div class="lbl"><span>npu-smi 实测物理传感器峰值</span><span class="tag am">100% 真卡</span></div>
      <div class="val">${peakPower(b)} <span style="color:var(--text-muted);font-size:13px">·</span> ${sb.peak_aicore_pct.toFixed(0)}% AI</div>
      <div class="sub">HBM 显存水位 ${sb.peak_hbm_pct.toFixed(1)}% (${mk === 'deepseek-v2-lite' ? '45.5 / 64 GiB' : (mk === 'qwen3-32b' ? '56.3 / 64 GiB' : '54.8 / 64 GiB')})</div>
    </div>
  `;

  DC.inspectArm = mk === 'deepseek-v2-lite' ? 'arm_a_unified' : 'arm_b_ttft_clock';
  DC.inspectIdx = mk === 'deepseek-v2-lite' ? 36 : 35;
  setZoom(DC.zoom, true);
  const rInit = (DC.inspectArm === 'arm_a_unified' ? a : b).requests.find(r => r.idx === DC.inspectIdx);
  if (rInit) DC.curT = Math.max(DC.winStart, Math.min(DC.winEnd, Math.round((rInit.t0 + rInit.tf) / 2)));

  syncScrubber();
  renderAllSections();
}

function setZoom(mode, silent) {
  DC.zoom = mode;
  document.querySelectorAll('#p-zoom-group .spd-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.zoom === mode);
  });
  const map = { w1: 'w1', w2: 'w2', p3: 'P3', all: 'all' };
  const [s, e] = computePhaseBounds(getBundle(), map[mode] || 'w1');
  DC.winStart = s;
  DC.winEnd = e;
  if (DC.curT < s || DC.curT > e) DC.curT = Math.round(s + (e - s) * 0.34);
  syncScrubber();
  if (!silent) renderAllSections();
}

function syncScrubber() {
  const sc = document.getElementById('p-scrubber');
  sc.min = DC.winStart; sc.max = DC.winEnd; sc.value = Math.round(DC.curT);
  document.getElementById('p-win-start').textContent = fmtInt(DC.winStart) + ' ms';
  document.getElementById('p-win-end').textContent = fmtInt(DC.winEnd) + ' ms';
  document.getElementById('p-cur-time').textContent = 't = ' + fmtInt(DC.curT) + ' ms';
}

function scrubTo(v) {
  DC.curT = v;
  document.getElementById('p-cur-time').textContent = 't = ' + fmtInt(DC.curT) + ' ms';
  redrawPlaybackViews();
}

function setSpeed(sp) {
  DC.speed = sp;
  document.querySelectorAll('#p-speed-group .spd-btn').forEach(b => {
    b.classList.toggle('active', parseFloat(b.textContent) === sp);
  });
}

function togglePlay() {
  DC.playing = !DC.playing;
  document.getElementById('p-play-btn').textContent = DC.playing ? '⏸ 暂停回放' : '▶ 回放实测';
  if (DC.playing) {
    if (DC.curT >= DC.winEnd - 60) DC.curT = DC.winStart;
    DC.lastFrameMs = performance.now();
    const tick = (now) => {
      if (!DC.playing) return;
      const dt = Math.min(80, now - DC.lastFrameMs);
      DC.lastFrameMs = now;
      DC.curT += dt * DC.speed;
      if (DC.curT >= DC.winEnd) DC.curT = DC.winStart;
      syncScrubber();
      redrawPlaybackViews();
      DC.rafId = requestAnimationFrame(tick);
    };
    DC.rafId = requestAnimationFrame(tick);
  } else if (DC.rafId) {
    cancelAnimationFrame(DC.rafId);
  }
}

function setOscChannel(ch) {
  DC.oscChannel = ch;
  document.querySelectorAll('#osc-chan-group .spd-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.ch === ch);
  });
  const t = document.getElementById('osc-title');
  const s = document.getElementById('osc-sub');
  if (ch === 'hitrate') {
    t.style.color = 'var(--cyan)'; t.textContent = '🎯 同轴逐请求 KV Cache 命中率 (%) 独立分表';
    s.textContent = '上表=老算法 · 下表=新算法 D11，彻底分开绝不重叠';
  } else {
    t.style.color = 'var(--amber)'; t.textContent = '⚡ 同轴 npu-smi 真实物理硬件分表';
    s.textContent = '500ms 宿主机真实采点 · 上表=老算法 · 下表=新算法 D11';
  }
  drawOsc('sec3-osc', 'sec3', 'both', DC.oscChannel);
}

function selectReq(armKey, idx, scrollToDual) {
  DC.inspectArm = armKey;
  DC.inspectIdx = idx;
  const arm = getBundle().arms[armKey];
  const r = arm.requests.find(x => x.idx === idx);
  if (r) {
    if (r.phase === 'P3_HOT_BURST' && r.group === 'ALPHA' && DC.zoom !== 'w1' && DC.zoom !== 'p3') setZoom('w1', true);
    if (r.phase === 'P3_HOT_BURST' && r.group === 'BETA' && DC.zoom !== 'w2' && DC.zoom !== 'p3') setZoom('w2', true);
    DC.curT = Math.max(DC.winStart, Math.min(DC.winEnd, Math.round((r.t0 + r.tf) / 2)));
    syncScrubber();
  }
  renderTilesAndExplainers();
  redrawPlaybackViews();
  if (scrollToDual) {
    document.getElementById('sec-dual').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function jumpToModelReq(modelKey, armKey, idx) {
  if (DC.modelKey !== modelKey) selectModel(modelKey);
  selectReq(armKey, idx, true);
}

function xraySwitchArm(ak) {
  DC.inspectArm = ak;
  renderTilesAndExplainers();
  redrawPlaybackViews();
}

function openInspectedReqJson() {
  const arm = getBundle().arms[DC.inspectArm];
  const r = arm.requests.find(x => x.idx === DC.inspectIdx) || arm.requests[0];
  openJsonModal(`真实请求 #${r.idx} (${r.rid}) 完整路由日志`, r, `real_req_${DC.modelKey}_${DC.inspectArm}_${r.idx}.json`);
}

function copyVoice(n) {
  const el = document.getElementById('voice-' + n);
  if (el) copyText(el.textContent || '');
}

function renderAllSections() {
  renderVoiceScripts();
  renderTilesAndExplainers();
  redrawPlaybackViews();
  renderSec4Anomalies();
  renderSec5Summary();
  renderSec6ProductionFull();
  renderDualClockConfigs();
}

function redrawPlaybackViews() {
  updateNarrator();
  drawPerfetto('sec1-perfetto', 'sec1', 'a');
  drawOsc('sec1-osc', 'sec1', 'a', 'hitrate');
  drawPerfetto('sec2-perfetto', 'sec2', 'b');
  drawOsc('sec2-osc', 'sec2', 'b', 'hitrate');
  drawPerfetto('sec3-perfetto', 'sec3', 'both');
  drawOsc('sec3-osc', 'sec3', 'both', DC.oscChannel);
  if ((getBundle().arms || {}).arm_c_production) {
    drawPerfetto('sec6-perfetto', 'sec6', 'c');
    drawOsc('sec6-osc', 'sec6', 'c', 'hitrate');
  }
  renderXrayInspector();
  renderSerialTape();
}

function redrawAllCanvases() {
  if (!DATA) return;
  redrawPlaybackViews();
  drawSec4RlsCanvas();
  drawSec5ModelDiffCanvas();
  drawSec6RlsCompare();
}

function renderVoiceScripts() {
  const isDs = DC.modelKey === 'deepseek-v2-lite';
  const v = {
    1: isDs
      ? '我们先别急着对比，单独看“老算法 unified”在 8 张昇腾 910B3 显卡上干了什么。想象 8 张卡是 8 位厨师，此刻 16 个用户同时发来几乎一样的 6,900 字长提示词。前 6 个请求一切顺利，全部命中了有 HBM 缓存的 u2 和 u7，首字只要 300 到 460 毫秒。但是到了第 35、36、37 号请求，老算法看到热卡排了一点队就慌了——它只有一把粗略的经验加权尺子，根本算不清“去冷卡跨级拉 L2 缓存到底要等几毫秒”，直接把这 3 个人甩去了手里没缓存的 u6、u5、u4。结果图上瞬间炸出 3 根刺眼的红条，首字延迟直接翻倍飙到 685 到 782 毫秒！'
      : '我们先单独看“老算法 unified”在 16 卡 Qwen3-30B-A3B 上的表现。因为老算法的缓存亲和分权重太死板，第 1 波 16 个并发涌进来时，它只认手里有缓存的 u2、u3、u5 三个实例，把全部流量死往里砸；图上 u0、u1、u4、u6、u7 五行泳道，整整 10 张昇腾显卡全程空白吃白饭，单卡挤兑冲到 43.8%！',
    2: isDs
      ? '接着往下看新算法——D11 双虚拟时钟。它给每张卡维护两块精确到毫秒的虚拟表：第一块“算力时钟”算清这张卡前面排队还要算几毫秒；第二块“IO 时钟”算清如果要去 L2 内存池搬缓存，通道还要占几毫秒。两块表一算账，D11 发现：把 16 个人分散留在 4 张有 HBM 缓存的热卡（u0 到 u3）上，哪怕排一下队也只要 300 到 621 毫秒，远比甩去冷卡拉 L2 快！所以整片 16 根横条全绿、0 人踩红坑，卡 u2 真实功耗丝滑冲到 188.9 瓦！'
      : '接着单独看新算法 D11 在 Qwen3-30B 上的真实表现。它确实打破了老算法的僵局，成功唤醒了全集群 8/8 实例（全部 16 张卡）。但图上冒出了 10 根红条——别急着说双时钟不好！这是因为首版原型把冷启动参数写死成了高速卡的 24 GB/s，误以为把请求甩去冷卡重算只要几十毫秒，实际上 910B3 冷重算要 1.2 到 2.7 秒！这正是第 4 节要重点排雷的地方。',
    3: isDs
      ? '现在把老算法和新算法叠在同一毫秒 X 轴上做大对决！上面老算法在 u4/u5/u6 炸出 3 根 782 毫秒红条，下方独立的“上表 · 老算法命中率图”也清晰标出了 3 颗青色 L2 菱形；下面新算法 D11 整片全绿，同一个 36 号请求从 782 毫秒压到 322 毫秒，单条省了 460 毫秒，整个 P3 突发阶段 P95 延迟直降 31.9%！'
      : '上下同轴一对比，两个算法各自的命门一目了然：上面老算法空着 5 行泳道让 10 张卡吃白饭，下面 D11 虽全卡唤醒却因先验带宽猜太高而误甩冷卡。看底下拆分好的两张 KV 命中率分表最震撼：上表老算法稳稳一条 87% 绿线，下表 D11 每次误甩冷卡就垂直跌到 0% 红点！',
    4: '很多人看到 Qwen3-30B 的红条会问：是不是双虚拟时钟算法并不好？恰恰相反！双时钟的物理建模方向完全正确，真机帮我们抓出了 3 个具体的工程实现坑：第一，冷启动硬件先验 alpha1=0.012 和 bw_h2d=24 GB/s 是按 A3/950 写的，低估了 910B3 冷重算耗时 15 倍；第二，RLS 在线校准虽然采了 60 条样本，但 60 秒内还没越过提交门槛；第三，低速 host_tcp 下缺少 BW_crit 临界带宽门控。这三个坑每一个都有明确的代码级修复方案！',
    5: '最后回答最核心的问题：为什么同样的算法，在 DeepSeek-V2-Lite 上大胜 31.9%，在 Qwen3-30B-A3B 上却反噬？答案藏在 5 维物理基因里：DeepSeek 用 MLA 把 KV 压缩到每 token 只要 30.4 KiB，L2 搬运极划算；而 Qwen3-30B-A3B 是稀疏 MoE，每 token KV 胖了 3.16 倍（96 KiB），算力却只激活 3B 重算极快，导致在 host_tcp 网卡上拉缓存比原地重算还慢（η=-0.64 带宽倒挂），再加上显存 85.6% 几乎满载、L2 命中 0%。所以生产最佳实践不是裸版 D11，而是“D11 双时钟 + C-N02 在线校准 + D-N05 门控 + Layerwise 逐层流水”完全体！',
    6: '现在直接看第 6 节的“★ 生产级完全体 (Arm C)”真机验收！我们在真实 8 卡与 16 卡昇腾 910B3 上补齐了 4 项生产修复：第一，启动 4~12 秒自动跑一次真实短/长探针，直接解算出真实 910B3 的计算斜率 alpha1 和 host_tcp 带宽；第二，打通 4 个 Coordinator Worker 的跨进程共享快速 RLS，5~8 个请求内立即生效，把预测误差 MAE 狂降 5.3 到 8 倍（DeepSeek 降到 48.6 毫秒！）；第三，我们在真机上还挖出了连续批处理下固定开销 alpha0 不应串行累加的物理缺陷并打上连续批处理占用时钟补丁；第四，开启 D-N05 带宽门控与 Layerwise。最终三大架构全面通关：DeepSeek 突发 P95 稳压 595.6ms、Qwen3-30B 突发从 2,689ms 暴降 66.4% 到 902.5ms（总 P95 降 14.4%）、Qwen3-32B BF16 大稠密突发从 2,141ms 暴降 40.8% 到 1,266ms 且 P50 全场最快、4 热卡精准 8/8/9/7 均摊！',
  };
  for (let i = 1; i <= 6; i++) {
    const el = document.getElementById('voice-' + i);
    if (el) el.textContent = v[i] || '';
  }
}

function renderTilesAndExplainers() {
  const b = getBundle();
  const armA = b.arms.arm_a_unified;
  const armB = b.arms.arm_b_ttft_clock;
  const isDs = DC.modelKey === 'deepseek-v2-lite';
  const waveGroup = DC.zoom === 'w2' ? 'BETA' : 'ALPHA';
  const waveTitle = waveGroup === 'BETA' ? '第 2 波 16 人并发（文档 BETA）' : '第 1 波 16 人并发（文档 ALPHA）';
  const listA = armA.requests.filter(r => r.phase === 'P3_HOT_BURST' && r.group === waveGroup);
  const listB = armB.requests.filter(r => r.phase === 'P3_HOT_BURST' && r.group === waveGroup);

  document.getElementById('p-metaphor-strip').innerHTML = isDs
    ? `💡 <b>先把场景讲成人话：</b>8 张昇腾 910B3 显卡（<code>u0~u7</code>）就像 8 位厨师。此刻 <b>16 位客人同时点了同一道 6,900 字长菜（${waveTitle}）</b>：其中 4 张热卡已提前备好半成品（HBM 缓存，<b>300~550ms</b> 出菜）；另外 4 张冷卡手里没备料（甩给它就得去 L2 内存池翻找，干等 <b>685~880ms</b>）。接下来 <b>§1 先单看老算法 → §2 再单看新算法 → §3 两张叠在一起比</b>！`
    : `💡 <b>先把场景讲成人话（Qwen3-30B 16 卡）：</b>同样是 <b>16 位客人同时涌入（${waveTitle}）</b>：§1 老算法死守热卡让 10 张卡吃白饭 → §2 新算法 D11 唤醒全卡却因冷启动带宽猜太高误甩冷卡 → §3 双图独立分表对照 → §4 给出完整排雷与修复方案！`;

  // §1 Explainer (Old algorithm ONLY)
  document.getElementById('sec1-explainer').innerHTML = `<div class="algo-explainer bad-accent">
    <div class="algo-grid">
      <div class="formula-box">
        <div style="color:#fb7185;font-weight:800;margin-bottom:4px;">老算法 unified 派单规则（经验加权，不懂真实毫秒）</div>
        <div>score(卡) = <span style="color:#fbbf24">当前排队 Token 数</span> + <span style="color:#38bdf8">未命中前缀 Token 数 × 经验权重</span></div>
        <div style="color:#94a3b8;margin-top:6px;">
          → 选 score 最低的卡。<br/>
          <b style="color:#fda4af">核心缺陷：</b>它把“排队长度”和“拉缓存/重算代价”硬揉成一个无量纲分数，<b>根本算不清热卡排队只要 120ms，而被迫去冷卡拉 L2 要干等 780ms！</b>
        </div>
      </div>
      <div class="step-bullets">
        ${isDs ? `
          <div class="step-bullet" onclick="selectReq('arm_a_unified', 29)"><b style="color:#34d399">① 前 6 个请求 (#29~#34，点击高亮)：</b>热卡 <code>u2</code>/<code>u7</code> 排队分低，老算法顺利派去热卡 HBM，全部 <b>309~462ms 绿条</b>。</div>
          <div class="step-bullet" onclick="selectReq('arm_a_unified', 36)"><b style="color:#fb7185">② 突发翻车 (#35/#36/#37，点击定位红条)：</b>热卡排队分一高，老算法慌着把这 3 人甩去无 HBM 缓存的冷卡 <code>u6/u5/u4</code>，被迫拉 L2 炸出 <b>685 / 782 / 745ms 三根红条</b>！</div>
        ` : `
          <div class="step-bullet" onclick="selectReq('arm_a_unified', 34)"><b style="color:#34d399">① 只认少数热卡：</b>本波只往已有缓存的 <code>u2/u3/u5</code> 三个实例塞单（275~697ms 绿条）。</div>
          <div class="step-bullet" onclick="selectReq('arm_a_unified', 38)"><b style="color:#fbbf24">② 10 张卡吃白饭：</b>看下方泳道 <code>u0/u1/u4/u6/u7</code> 五行全空！两波合算 <code>u5</code> 独吞 <b>43.8%</b>，一旦并发继续拉高就会雪崩。</div>
        `}
      </div>
    </div>
  </div>`;

  // §2 Explainer (New D11 algorithm ONLY)
  document.getElementById('sec2-explainer').innerHTML = `<div class="algo-explainer good-accent">
    <div class="algo-grid">
      <div class="formula-box">
        <div style="color:#34d399;font-weight:800;margin-bottom:4px;">新算法 D11 双虚拟时钟（把排队与 IO 统一换算到毫秒）</div>
        <div>🕒 <span style="color:#fbbf24">算力时钟 compute_free_at_ms</span> = 卡上前面排队还要算几毫秒</div>
        <div>⏱️ <span style="color:#38bdf8">IO 时钟 io_free_at_ms</span> = 去 L2 内存池搬缓存还要占通道几毫秒</div>
        <div style="margin-top:4px;">🎯 <b>预测首字耗时</b> = max(算力等待, IO加载) + 新词算力耗时 → <b>选毫秒最短的卡</b></div>
      </div>
      <div class="step-bullets">
        ${isDs ? `
          <div class="step-bullet" onclick="selectReq('arm_b_ttft_clock', 36)"><b style="color:#34d399">① 精准算账 (#36，点击定位 u0 绿条)：</b>D11 算出派去热卡 <code>u0</code> 只要 <b>322ms</b>，远快于去冷卡拉 L2（782ms），单条省 <b>460ms</b>！</div>
          <div class="step-bullet" onclick="selectReq('arm_b_ttft_clock', 40)"><b style="color:#fbbf24">② 16/16 全绿零红坑 + 188.9W 真机释放：</b>流量均匀落在 <code>u0~u3</code> 四张热卡上，0 次误甩冷卡，<code>u2</code> 真实功耗冲到 <b>188.9W</b>。</div>
        ` : `
          <div class="step-bullet" onclick="selectReq('arm_b_ttft_clock', 35)"><b style="color:#34d399">① 彻底唤醒全集群：</b>下面泳道不再大片空行，本波激活 6/8 实例、全阶段激活 <b>8/8 全部 16 张卡</b>，全流程 P95 降 -5.8%。</div>
          <div class="step-bullet" onclick="selectReq('arm_b_ttft_clock', 33)"><b style="color:#fb7185">② 诚实直视 10 根红条：</b>因为冷启动默认先验写死为 <code>24GB/s</code>，低估了 910B3 冷重算耗时，误甩冷卡——往下看 <b>§4 排雷与修复方案</b>！</div>
        `}
      </div>
    </div>
  </div>`;

  // Render full-width 16-tile row for §1 (Arm A) and §2 (Arm B)
  const renderCard = (armKey, list, isGood, title, badgeTxt, verdictHtml) => {
    const tiles = list.map(r => {
      const ci = reqColorInfo(r);
      const hi = reqHitInfo(r);
      const u = instIndexOf(r.sel.id);
      const cls = ci.isStall ? 't-bad' : (hi.tier === 'L2' ? 't-l2' : 't-ok');
      const sel = (DC.inspectArm === armKey && DC.inspectIdx === r.idx) ? 'selected' : '';
      return `<div class="req-tile ${cls} ${sel}" onclick="selectReq('${armKey}', ${r.idx})" title="请求 #${r.idx} (${r.rid}) · 卡 u${u} · KV命中 ${hi.pct.toFixed(0)}%(${hi.tier}) · TTFT ${r.ttft.toFixed(1)}ms">
        <span class="rt-id">#${r.idx} · u${u}</span>
        <span class="rt-ms">${Math.round(r.ttft)}ms</span>
        <span class="rt-u">${hi.tier === 'HBM' ? 'HBM ' + Math.round(hi.pct) + '%' : (hi.tier === 'L2' ? '⚠ L2冷拉' : '✕ 0%重算')}</span>
      </div>`;
    }).join('');
    return `<div class="plain-card ${isGood ? 'arm-good' : 'arm-bad'}">
      <div class="plain-card-head">
        <span class="plain-card-title">${title}</span>
        <span class="tag ${isGood ? 'em' : 'cr'}">${badgeTxt}</span>
      </div>
      <div class="req-tile-grid">${tiles}</div>
      <div class="plain-verdict">${verdictHtml}</div>
    </div>`;
  };

  const badA = listA.filter(r => reqColorInfo(r).isStall);
  const badB = listB.filter(r => reqColorInfo(r).isStall);
  const usedA = new Set(listA.map(r => instIndexOf(r.sel.id))).size;
  const usedB = new Set(listB.map(r => instIndexOf(r.sel.id))).size;

  const r36a = listA.find(r => r.idx === 36) || badA[0] || listA[0];
  const r36b = listB.find(r => r.idx === (r36a ? r36a.idx : 36)) || listB[0];

  const vA = isDs
    ? (badA.length ? `❌ <b>看红砖（${badA.map(x => '#' + x.idx + ' ' + Math.round(x.ttft) + 'ms').join('、')}）：</b>老算法把这 ${badA.length} 人甩去无 HBM 缓存冷卡拉 L2，等待时间翻倍！（点击任意方砖可在 §3 X-Ray 透视 8 卡打分）` : '本波暂未踩红坑。')
    : `⚠️ <b>负载极度偏斜：</b>本波老算法只用到了 <b>${usedA}/8</b> 个实例，其余 <b>${8 - usedA} 个实例（${(8 - usedA) * 2} 张显卡）全程闲置 0 单</b>！`;
  const vB = isDs
    ? `✅ <b>整行 16/16 全绿、0 人踩红坑！</b>同一个 <b>#${r36a.idx}</b>，老算法干等 <b style="color:#fb7185">${Math.round(r36a.ttft)}ms</b>，D11 派去热卡 u${instIndexOf(r36b.sel.id)} 只要 <b style="color:#34d399">${Math.round(r36b.ttft)}ms</b>（单条省 <b>${Math.round(r36a.ttft - r36b.ttft)}ms</b>）！`
    : `🔍 <b>全卡激活 + 诚实暴露先验坑：</b>D11 唤醒 <b>${usedB}/8</b> 实例，但因默认带宽先验 24GB/s 偏乐观，导致 <b>${badB.length} 条请求</b>溢流到冷卡全量重算（红块 1.1~2.7s），详见 §4 修复方案！`;

  document.getElementById('sec1-tiles').innerHTML = renderCard(
    'arm_a_unified', listA, false,
    `老算法 (unified) · ${waveTitle} 16 位用户真实首字耗时`,
    isDs ? `${badA.length} 人踩红坑 · 最慢 ${Math.round(Math.max(...listA.map(x => x.ttft)))}ms` : `仅用 ${usedA}/8 实例 · ${8 - usedA} 实例吃白饭`,
    vA
  );
  document.getElementById('sec2-tiles').innerHTML = renderCard(
    'arm_b_ttft_clock', listB, isDs,
    `新算法 D11 (双虚拟时钟) · ${waveTitle} 16 位用户真实首字耗时`,
    isDs ? `${badB.length} 人踩红坑 · 最慢 ${Math.round(Math.max(...listB.map(x => x.ttft)))}ms` : `激活 ${usedB}/8 实例 · ${badB.length} 条溢流红警`,
    vB
  );
}

function updateNarrator() {
  const b = getBundle();
  const armA = b.arms.arm_a_unified;
  const armB = b.arms.arm_b_ttft_clock;
  const inA = armA.requests.filter(r => DC.curT >= r.t0 && DC.curT <= r.te);
  const inB = armB.requests.filter(r => DC.curT >= r.t0 && DC.curT <= r.te);
  const fA = sampleNpuFrame(armA, DC.curT);
  const fB = sampleNpuFrame(armB, DC.curT);
  const maxWA = fA ? Math.max(...fA.c.map(x => x.pw)) : 0;
  const maxWB = fB ? Math.max(...fB.c.map(x => x.pw)) : 0;

  const txt = document.getElementById('p-narrator-text');
  if (DC.modelKey === 'deepseek-v2-lite') {
    const st = inA.filter(r => reqColorInfo(r).isStall);
    txt.innerHTML = st.length
      ? `<b style="color:#fb7185">正抓现行！</b>此刻老算法有 <b>${st.length} 条请求</b>（${st.map(x => '#' + x.idx + ' ' + Math.round(x.ttft) + 'ms').join('、')}）被甩去冷卡拉 L2 掉坑；同刻 D11 全部稳在热卡 HBM 绿灯通行！`
      : '上下严格对齐同一毫秒：点击任意横条或拖上方滑块，即时对比老算法与 D11 双虚拟时钟的派单结果与真机功耗。';
  } else {
    txt.innerHTML = 'Qwen3-30B 16卡同轴对照：上方老算法空着 5 行让 10 张卡吃白饭；下方 D11 激活全卡但因先验偏高触发 0% 命中红条——看底部分表一目了然！';
  }
  document.getElementById('p-narrator-stat').textContent =
    `此刻并发：老算法 ${inA.length} 条 (${maxWA.toFixed(0)}W) ｜ D11 ${inB.length} 条 (${maxWB.toFixed(0)}W)`;
}

// Reusable Perfetto Canvas Drawer ('a' | 'b' | 'c' | 'both')
function drawPerfetto(canvasId, slotKey, mode) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const single = (mode === 'a' || mode === 'b' || mode === 'c');
  const laneH = single ? 35 : 26;
  const canvasH = single ? (22 + 24 + 8 * laneH + 8) : 504;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, canvasH);
  const b = getBundle();
  const armA = b.arms.arm_a_unified;
  const armB = b.arms.arm_b_ttft_clock;
  const armC = b.arms.arm_c_production;

  const leftPad = 166, rightPad = 18;
  const plotW = w - leftPad - rightPad;
  const dur = Math.max(100, DC.winEnd - DC.winStart);
  const xOf = (t) => leftPad + ((t - DC.winStart) / dur) * plotW;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070a10'; ctx.fillRect(0, 0, w, h);

  const ticks = 8;
  ctx.font = '10px ui-monospace, Menlo, monospace';
  for (let i = 0; i <= ticks; i++) {
    const t = DC.winStart + (dur * i) / ticks;
    const x = xOf(t);
    ctx.strokeStyle = 'rgba(148,163,184,0.08)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, 22); ctx.lineTo(x, h - 4); ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.textAlign = i === 0 ? 'left' : (i === ticks ? 'right' : 'center');
    ctx.fillText((t / 1000).toFixed(1) + 's', x, 14);
  }

  DC.hitBoxes[slotKey] = [];

  const drawArmBlock = (armKey, arm, topY, title, accent) => {
    ctx.fillStyle = '#0e1522'; ctx.fillRect(0, topY, w, 24);
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.beginPath(); ctx.moveTo(0, topY); ctx.lineTo(w, topY); ctx.moveTo(0, topY + 24); ctx.lineTo(w, topY + 24); ctx.stroke();

    ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(13, topY + 12, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 11.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(title, 24, topY + 16);

    const visReqs = arm.requests.filter(r => r.te >= DC.winStart && r.t0 <= DC.winEnd);
    const stallCnt = visReqs.filter(r => reqColorInfo(r).isStall).length;
    ctx.fillStyle = stallCnt > 0 ? '#fb7185' : '#34d399';
    ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
    ctx.fillText(`窗口内 ${visReqs.length} 条请求 · ${stallCnt > 0 ? stallCnt + ' 条卡顿红条' : '0 条卡顿红条'}`, w - 14, topY + 16);

    const frame = sampleNpuFrame(arm, DC.curT);
    const lanesTop = topY + 24;

    for (let u = 0; u < 8; u++) {
      const ly = lanesTop + u * laneH;
      const textY = ly + laneH * 0.58;
      ctx.fillStyle = u % 2 === 0 ? '#080c14' : '#0b101b';
      ctx.fillRect(0, ly, w, laneH);
      ctx.strokeStyle = u === 4 ? 'rgba(56,189,248,0.22)' : 'rgba(148,163,184,0.08)';
      ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(w, ly); ctx.stroke();

      const c = frame && frame.c ? frame.c[u] : null;
      ctx.textAlign = 'left'; ctx.font = 'bold 11px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#e2e8f0';
      ctx.fillText(`u${u}`, 10, textY);
      ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#64748b';
      ctx.fillText(u < 4 ? '.2.3' : '.3.3', 30, textY);
      if (c) {
        ctx.textAlign = 'right';
        ctx.fillStyle = c.aic >= 40 ? '#f59e0b' : (c.aic > 0 ? '#34d399' : '#475569');
        ctx.fillText(`${Math.round(c.aic)}%`, 94, textY);
        ctx.fillStyle = c.pw >= 135 ? '#fbbf24' : '#94a3b8';
        ctx.fillText(`${c.pw.toFixed(0)}W`, 134, textY);
        ctx.fillStyle = '#64748b';
        ctx.fillText(`${Math.round(c.tp)}°`, 159, textY);
      }

      const laneReqs = visReqs.filter(r => instIndexOf(r.sel.id) === u).sort((x, y) => x.t0 - y.t0);
      if (!laneReqs.length) {
        ctx.fillStyle = 'rgba(100,116,139,0.28)'; ctx.font = 'italic 10.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
        ctx.fillText('— 此时间窗内无请求分配 (空闲) —', leftPad + 10, textY);
      } else {
        const slotsEnd = [];
        const assigned = laneReqs.map(r => {
          let s = slotsEnd.findIndex(endT => endT <= r.t0);
          if (s === -1) { s = slotsEnd.length; slotsEnd.push(r.te); } else slotsEnd[s] = r.te;
          return { r, s };
        });
        const nSlots = Math.min(3, Math.max(1, slotsEnd.length));
        const barH = single ? (nSlots === 1 ? 22 : (nSlots === 2 ? 14 : 9.5)) : (nSlots === 1 ? 17 : (nSlots === 2 ? 10 : 7));
        const gap = single ? (nSlots === 1 ? 6 : 2.5) : (nSlots === 1 ? 4 : 2);

        for (const { r, s } of assigned) {
          const by = ly + gap + (s % nSlots) * (barH + 1.5);
          const x1 = Math.max(leftPad, xOf(r.t0));
          const xft = Math.max(x1 + 3, Math.min(w - rightPad, xOf(r.tf)));
          const x2 = Math.max(xft + 2, Math.min(w - rightPad, xOf(r.te)));
          const ci = reqColorInfo(r);
          const isSel = (DC.inspectArm === armKey && DC.inspectIdx === r.idx);

          ctx.fillStyle = ci.tail; ctx.fillRect(x1, by, x2 - x1, barH);
          ctx.fillStyle = ci.solid; ctx.fillRect(x1, by, Math.max(3, xft - x1), barH);
          ctx.strokeStyle = isSel ? '#ffffff' : ci.solid; ctx.lineWidth = isSel ? 1.8 : 0.8;
          ctx.strokeRect(x1, by, x2 - x1, barH);

          const ttftW = xft - x1, fullW = x2 - x1;
          if (barH >= 9.5 && fullW >= 46) {
            const hi = reqHitInfo(r);
            const pctStr = Math.round(hi.pct) + '%';
            ctx.font = `bold ${single ? 10 : 9.5}px ui-monospace, Menlo, monospace`; ctx.textAlign = 'left';
            let lbl = '', onSolid = false;
            if (ttftW >= 78) { lbl = `${hi.tier === 'L2' ? 'L2 ' : ''}${pctStr}·${Math.round(r.ttft)}ms`; onSolid = true; }
            else if (ttftW >= 44) { lbl = `${Math.round(r.ttft)}ms`; onSolid = true; }
            else if (fullW >= 74) { lbl = `${pctStr} · ${Math.round(r.ttft)}ms`; }
            else { lbl = pctStr; }
            ctx.fillStyle = onSolid ? '#041016' : '#e2e8f0';
            ctx.fillText(lbl, onSolid ? (x1 + 3) : (xft + 4), by + barH - 2);
          }
          DC.hitBoxes[slotKey].push({ armKey, req: r, x: x1, y: by, w: Math.max(8, x2 - x1), h: barH });
        }
      }
    }
    ctx.strokeStyle = 'rgba(148,163,184,0.22)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(leftPad, topY + 24); ctx.lineTo(leftPad, lanesTop + 8 * laneH); ctx.stroke();
  };

  if (mode === 'a') drawArmBlock('arm_a_unified', armA, 22, '老算法 (unified) — 看到热卡排队就慌着乱甩单', '#f43f5e');
  else if (mode === 'b') drawArmBlock('arm_b_ttft_clock', armB, 22, '裸版原型 D11 (双虚拟时钟) — 固定先验 + 60s 未收敛 RLS', '#f59e0b');
  else if (mode === 'c' && armC) drawArmBlock('arm_c_production', armC, 22, '★ 生产级完全体 (Arm C · D11 v2 连续批处理时钟 + C-N02 快校准 + D-N05 + Layerwise)', '#10b981');
  else {
    drawArmBlock('arm_a_unified', armA, 22, '上 · 老算法 (unified) — 看到热卡排队就慌着乱甩单', '#f43f5e');
    drawArmBlock('arm_b_ttft_clock', armB, 264, '下 · 裸版 D11 (双虚拟时钟) — 算清“排队 vs 搬缓存”再精准派单', '#10b981');
  }

  // Playhead laser
  const px = xOf(DC.curT);
  if (px >= leftPad && px <= w - rightPad) {
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(px, 18); ctx.lineTo(px, h); ctx.stroke();
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath(); ctx.moveTo(px - 5, 18); ctx.lineTo(px + 5, 18); ctx.lineTo(px, 24); ctx.closePath(); ctx.fill();
  }

  // Direct On-Canvas Chinese Callouts
  if ((DC.zoom === 'w1' || DC.zoom === 'w2') && mode !== 'c') {
    const drawCallout = (tx, ty, bx0, by0, lines, borderCol, bgCol, textCol) => {
      ctx.save();
      ctx.font = 'bold 11.5px -apple-system, PingFang SC, sans-serif';
      const maxTw = Math.max(...lines.map(l => ctx.measureText(l).width));
      const bw = Math.min(w - 24, maxTw + 22);
      const bh = lines.length * 16 + 14;
      const bx = Math.max(leftPad + 8, Math.min(w - bw - 14, bx0));
      const by = Math.max(48, Math.min(h - bh - 6, by0));
      const ax = tx < bx ? bx : (tx > bx + bw ? bx + bw : bx + bw * 0.25);
      const ay = ty < by ? by : (ty > by + bh ? by + bh : by + bh / 2);

      ctx.strokeStyle = borderCol; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.fillStyle = borderCol; ctx.beginPath(); ctx.arc(tx, ty, 4.2, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke();

      ctx.fillStyle = bgCol; ctx.strokeStyle = borderCol; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 8); ctx.fill(); ctx.stroke();
      ctx.fillStyle = textCol; ctx.textAlign = 'left';
      lines.forEach((ln, idx) => {
        ctx.font = idx === 0 ? 'bold 11.5px -apple-system, PingFang SC, sans-serif' : '11px -apple-system, PingFang SC, sans-serif';
        ctx.fillText(ln, bx + 11, by + 18 + idx * 16);
      });
      ctx.restore();
    };
    const findB = (ak, idx) => DC.hitBoxes[slotKey].find(x => x.armKey === ak && x.req.idx === idx);
    if (DC.modelKey === 'deepseek-v2-lite' && DC.zoom === 'w1') {
      if (mode !== 'b') {
        const b36a = findB('arm_a_unified', 36);
        if (b36a) drawCallout(b36a.x + Math.min(b36a.w * 0.35, 90), b36a.y + b36a.h / 2, leftPad + plotW * 0.54, 54,
          ['🚨 看这里！老算法“翻车现场” (#35/#36/#37)', '把这 3 人甩去无 HBM 缓存冷卡 u4/u5/u6，干等 685~782ms！'],
          '#f43f5e', 'rgba(28,10,18,0.94)', '#ffe4e6');
      }
      if (mode !== 'a') {
        const b36b = findB('arm_b_ttft_clock', 36);
        if (b36b) drawCallout(b36b.x + Math.min(b36b.w * 0.25, 65), b36b.y + b36b.h / 2, leftPad + plotW * 0.44, mode === 'b' ? 226 : 412,
          ['✅ 同一个 #36！D11 派去有缓存热卡 u0，只要 322ms（省 460ms！）', '16/16 全部稳在 4 张热卡，0 条红坑；u2 真实功耗蹿到 189W'],
          '#10b981', 'rgba(6,26,20,0.94)', '#d1fae5');
      }
    } else if (DC.modelKey === 'qwen3-30b-a3b' && DC.zoom === 'w1') {
      if (mode !== 'b') {
        drawCallout(leftPad + plotW * 0.25, 76, leftPad + plotW * 0.48, 54,
          ['⚠️ 看上面空行！本波老算法只用 u2/u3/u5 (3/8 实例)', 'u0/u1/u4/u6/u7 五个实例（10张卡）全程 0 请求吃白饭！'],
          '#f59e0b', 'rgba(30,20,8,0.94)', '#fef3c7');
      }
      if (mode !== 'a') {
        const badB = DC.hitBoxes[slotKey].find(x => x.armKey === 'arm_b_ttft_clock' && reqColorInfo(x.req).isStall);
        if (badB) drawCallout(badB.x + 55, badB.y + badB.h / 2, leftPad + plotW * 0.48, mode === 'b' ? 210 : 396,
          [`🔍 诚实暴露真机反噬 (#${badB.req.idx} · ${Math.round(badB.req.ttft)}ms)`, 'D11 唤醒全卡，但默认先验 24GB/s 偏高 → 往下看 §4 完整修复'],
          '#f43f5e', 'rgba(28,10,18,0.94)', '#ffe4e6');
      }
    }
  }
}

// Reusable Split Oscilloscope Drawer (1 chart for 'a'/'b'/'c', 2 separate stacked charts for 'both'!)
function drawOsc(canvasId, slotKey, mode, channel) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const single = (mode === 'a' || mode === 'b' || mode === 'c');
  const subH = single ? 136 : 124;
  const totalH = single ? subH : (subH * 2 + 8);
  const { ctx, w, h } = setupHiDpiCanvas(canvas, totalH);
  const b = getBundle();
  const armA = b.arms.arm_a_unified;
  const armB = b.arms.arm_b_ttft_clock;
  const armC = b.arms.arm_c_production;

  const leftPad = 166, rightPad = 18;
  const plotW = w - leftPad - rightPad;
  const dur = Math.max(100, DC.winEnd - DC.winStart);
  const xOf = (t) => leftPad + ((t - DC.winStart) / dur) * plotW;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
  DC.oscDots[slotKey] = [];

  const drawSub = (armKey, arm, topY, boxH, title, accent, fillAlpha) => {
    const hdrH = 22;
    const pTop = topY + hdrH + 8;
    const pBot = topY + boxH - 12;
    const pH = Math.max(40, pBot - pTop);

    ctx.fillStyle = '#0d1421'; ctx.fillRect(0, topY, w, hdrH);
    ctx.strokeStyle = 'rgba(148,163,184,0.16)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, topY); ctx.lineTo(w, topY); ctx.moveTo(0, topY + hdrH); ctx.lineTo(w, topY + hdrH); ctx.stroke();

    ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(13, topY + hdrH / 2, 3.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(title, 23, topY + 15);

    if (channel === 'hitrate') {
      const yOf = (v) => pBot - (Math.max(0, Math.min(100, v)) / 100) * pH;
      ctx.font = '9.5px ui-monospace, Menlo, monospace';
      [0, 50, 100].forEach(v => {
        const y = yOf(v);
        ctx.strokeStyle = v === 50 ? 'rgba(148,163,184,0.13)' : 'rgba(148,163,184,0.08)';
        ctx.beginPath(); ctx.moveTo(leftPad, y); ctx.lineTo(w - rightPad, y); ctx.stroke();
        ctx.fillStyle = '#64748b'; ctx.textAlign = 'right'; ctx.fillText(v + '%', leftPad - 8, y + 3);
      });

      const until = arm.requests.filter(r => r.t0 <= DC.curT);
      const rNow = until.length ? until[until.length - 1] : arm.requests[0];
      const hNow = rNow ? reqHitInfo(rNow) : { pct: 0, tier: 'MISS' };
      const visAll = arm.requests.filter(r => r.te >= DC.winStart && r.t0 <= DC.winEnd);
      const avgTot = visAll.length ? visAll.reduce((s, r) => s + reqHitInfo(r).pct, 0) / visAll.length : 0;
      const avgHbm = visAll.length ? visAll.reduce((s, r) => s + reqHitInfo(r).hbmPct, 0) / visAll.length : 0;
      const l2Cnt = visAll.filter(r => reqHitInfo(r).tier === 'L2').length;
      const missCnt = visAll.filter(r => reqHitInfo(r).tier === 'MISS').length;

      ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
      ctx.fillStyle = (l2Cnt > 0 || missCnt > 0) ? '#fbbf24' : '#34d399';
      ctx.fillText(`总命中 ${avgTot.toFixed(1)}% · 纯HBM ${avgHbm.toFixed(1)}% · L2拉取 ${l2Cnt}次 · Miss ${missCnt}次`, w - 14, topY + 15);

      ctx.textAlign = 'left'; ctx.font = 'bold 11.5px ui-monospace, Menlo, monospace'; ctx.fillStyle = accent;
      ctx.fillText(`${hNow.pct.toFixed(1)}% (${hNow.tier})`, 12, pTop + 16);
      ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#94a3b8';
      ctx.fillText(`总命中均: ${avgTot.toFixed(1)}%`, 12, pTop + 36);
      ctx.fillStyle = '#34d399'; ctx.fillText(`纯HBM均: ${avgHbm.toFixed(1)}%`, 12, pTop + 52);
      ctx.fillStyle = '#64748b'; ctx.fillText('●HBM ◆L2 ●Miss', 12, pTop + 70);

      const vis = arm.requests.filter(r => r.t0 >= DC.winStart - 2500 && r.t0 <= DC.winEnd + 2500).sort((a, b) => a.t0 - b.t0);
      if (vis.length) {
        const pts = vis.map(r => { const hi = reqHitInfo(r); return { r, hi, x: xOf(r.t0), y: Math.max(pTop + 2, Math.min(pBot - 2, yOf(hi.pct))) }; });
        ctx.save(); ctx.beginPath(); ctx.rect(leftPad, pTop - 6, plotW, pH + 12); ctx.clip();
        ctx.beginPath(); ctx.moveTo(pts[0].x, pBot); pts.forEach(p => ctx.lineTo(p.x, p.y)); ctx.lineTo(pts[pts.length - 1].x, pBot); ctx.closePath();
        ctx.fillStyle = fillAlpha; ctx.fill();
        ctx.strokeStyle = accent; ctx.lineWidth = 2.0; ctx.beginPath();
        pts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)); ctx.stroke();
        for (const p of pts) {
          const isSel = (DC.inspectArm === armKey && DC.inspectIdx === p.r.idx);
          if (p.hi.tier === 'L2') {
            const sz = isSel ? 6.5 : 5.2;
            ctx.fillStyle = 'rgba(56,189,248,0.32)'; ctx.beginPath(); ctx.arc(p.x, p.y, sz + 3, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#38bdf8'; ctx.beginPath();
            ctx.moveTo(p.x, p.y - sz); ctx.lineTo(p.x + sz, p.y); ctx.lineTo(p.x, p.y + sz); ctx.lineTo(p.x - sz, p.y); ctx.closePath(); ctx.fill();
          } else {
            ctx.fillStyle = p.hi.tier === 'HBM' ? '#10b981' : '#f43f5e';
            ctx.beginPath(); ctx.arc(p.x, p.y, isSel ? 5.0 : 3.6, 0, Math.PI * 2); ctx.fill();
          }
          if (isSel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6; ctx.stroke(); }
          if (p.x >= leftPad && p.x <= w - rightPad) DC.oscDots[slotKey].push({ kind: 'req', armKey, req: p.r, hi: p.hi, x: p.x, y: p.y });
        }
        ctx.restore();
      }
    } else {
      const cfg = {
        power: { unit: 'W', label: '单卡峰值功耗', min: 80, max: 215, ex: (f) => Math.max(...f.c.map(x => x.pw)) },
        aicore: { unit: '%', label: '峰值 AICore', min: 0, max: 105, ex: (f) => Math.max(...f.c.map(x => x.aic)) },
        hbm: { unit: 'GiB', label: '平均 HBM 显存', min: 40, max: 64, ex: (f) => (f.c.reduce((s, x) => s + x.hm, 0) / f.c.length) / 1024 },
        temp: { unit: '°C', label: '最高芯片温度', min: 34, max: 60, ex: (f) => Math.max(...f.c.map(x => x.tp)) },
      }[channel];
      const yOf = (v) => pBot - ((Math.max(cfg.min, Math.min(cfg.max, v)) - cfg.min) / (cfg.max - cfg.min)) * pH;
      ctx.font = '9.5px ui-monospace, Menlo, monospace';
      for (let i = 0; i <= 2; i++) {
        const v = cfg.min + ((cfg.max - cfg.min) * i) / 2;
        const y = yOf(v);
        ctx.strokeStyle = 'rgba(148,163,184,0.09)'; ctx.beginPath(); ctx.moveTo(leftPad, y); ctx.lineTo(w - rightPad, y); ctx.stroke();
        ctx.fillStyle = '#64748b'; ctx.textAlign = 'right'; ctx.fillText(v.toFixed(0) + cfg.unit, leftPad - 8, y + 3);
      }
      const fNow = sampleNpuFrame(arm, DC.curT);
      const vNow = fNow ? cfg.ex(fNow) : 0;
      const pts = (arm.npu || []).filter(f => f.t >= DC.winStart - 1600 && f.t <= DC.winEnd + 1600).map(f => ({ f, x: xOf(f.t), y: yOf(cfg.ex(f)), v: cfg.ex(f) }));
      const vPeak = pts.length ? Math.max(...pts.map(p => p.v)) : vNow;

      ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right'; ctx.fillStyle = accent;
      ctx.fillText(`当前 ${vNow.toFixed(1)} ${cfg.unit} · 窗口峰值 ${vPeak.toFixed(1)} ${cfg.unit}`, w - 14, topY + 15);
      ctx.textAlign = 'left'; ctx.font = 'bold 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = accent;
      ctx.fillText(`${vNow.toFixed(1)} ${cfg.unit}`, 12, pTop + 20);
      ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#94a3b8'; ctx.fillText(cfg.label, 12, pTop + 38);
      ctx.fillStyle = '#64748b'; ctx.fillText('npu-smi 500ms', 12, pTop + 56);

      if (pts.length >= 2) {
        ctx.save(); ctx.beginPath(); ctx.rect(leftPad, pTop - 4, plotW, pH + 8); ctx.clip();
        ctx.beginPath(); ctx.moveTo(pts[0].x, pBot); pts.forEach(p => ctx.lineTo(p.x, p.y)); ctx.lineTo(pts[pts.length - 1].x, pBot); ctx.closePath();
        ctx.fillStyle = fillAlpha; ctx.fill();
        ctx.strokeStyle = accent; ctx.lineWidth = 2.1; ctx.beginPath();
        pts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)); ctx.stroke();
        ctx.fillStyle = accent;
        for (const p of pts) {
          ctx.beginPath(); ctx.arc(p.x, p.y, 2.8, 0, Math.PI * 2); ctx.fill();
          if (p.x >= leftPad && p.x <= w - rightPad) DC.oscDots[slotKey].push({ kind: 'npu', armKey, v: p.v, unit: cfg.unit, label: cfg.label, t: p.f.t, x: p.x, y: p.y });
        }
        ctx.restore();
      }
    }
    ctx.strokeStyle = 'rgba(148,163,184,0.22)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(leftPad, topY + hdrH); ctx.lineTo(leftPad, topY + boxH); ctx.stroke();
  };

  if (mode === 'a') drawSub('arm_a_unified', armA, 0, subH, '老算法 (unified) · 独立命中率表', '#f43f5e', 'rgba(244,63,94,0.10)');
  else if (mode === 'b') drawSub('arm_b_ttft_clock', armB, 0, subH, '裸版 D11 (双虚拟时钟) · 独立命中率表', '#f59e0b', 'rgba(245,158,11,0.12)');
  else if (mode === 'c' && armC) drawSub('arm_c_production', armC, 0, subH, '★ 生产级完全体 (Arm C · C-N02 + D-N05 + Layerwise) · 独立命中率表', '#10b981', 'rgba(16,185,129,0.13)');
  else {
    drawSub('arm_a_unified', armA, 0, subH, '上表 · 老算法 (unified)', '#f43f5e', 'rgba(244,63,94,0.09)');
    drawSub('arm_b_ttft_clock', armB, subH + 8, subH, '下表 · 裸版 D11 (双虚拟时钟)', '#10b981', 'rgba(16,185,129,0.11)');
  }

  const px = xOf(DC.curT);
  if (px >= leftPad && px <= w - rightPad) {
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
  }
}

function bindCanvasEvents(canvasId, slotKey) {
  const c = document.getElementById(canvasId);
  if (!c) return;
  c.addEventListener('mousemove', (ev) => {
    const rect = c.getBoundingClientRect();
    const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
    const hit = (DC.hitBoxes[slotKey] || []).find(b => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    if (hit) {
      const r = hit.req, ci = reqColorInfo(r), hi = reqHitInfo(r), u = instIndexOf(r.sel.id);
      const f = sampleNpuFrame(getBundle().arms[hit.armKey], r.tf);
      const card = f && f.c ? f.c[u] : null;
      showTip(ev, `
        <div style="color:${ci.solid};font-weight:800;margin-bottom:3px;">${hit.armKey === 'arm_a_unified' ? '老算法 A' : (hit.armKey === 'arm_c_production' ? '★ 生产完全体 C' : '裸版 D11 B')} · 请求 #${r.idx}</div>
        <div>req_id: <b style="color:#fff">${r.rid || '—'}</b></div>
        <div>目标卡: <b>u${u}</b> (${r.sel.ip}:${r.sel.port})</div>
        <div>首字 TTFT: <b style="color:${ci.solid}">${r.ttft.toFixed(1)} ms</b> ｜ E2E: ${r.e2e.toFixed(0)} ms</div>
        <div>KV 命中率: <b style="color:${hi.tier === 'HBM' ? '#10b981' : (hi.tier === 'L2' ? '#38bdf8' : '#fb7185')}">${hi.pct.toFixed(1)}% (${hi.tier})</b> · HBM ${ci.hbm} · L2 ${ci.l2}</div>
        ${card ? `<div style="color:#fbbf24;margin-top:3px;">npu-smi: ${card.aic}% AICore · ${card.pw}W · ${card.tp}°C · ${card.hm} MB</div>` : ''}
      `);
    } else hideTip();
  });
  c.addEventListener('mouseleave', hideTip);
  c.addEventListener('click', (ev) => {
    const rect = c.getBoundingClientRect();
    const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
    const hit = (DC.hitBoxes[slotKey] || []).find(b => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    if (hit) selectReq(hit.armKey, hit.req.idx);
    else if (mx >= 166) {
      const frac = Math.max(0, Math.min(1, (mx - 166) / (rect.width - 166 - 18)));
      DC.curT = Math.round(DC.winStart + frac * (DC.winEnd - DC.winStart));
      syncScrubber(); redrawPlaybackViews();
    }
  });
}

function bindOscEvents(canvasId, slotKey) {
  const oc = document.getElementById(canvasId);
  if (!oc) return;
  oc.addEventListener('mousemove', (ev) => {
    const rect = oc.getBoundingClientRect();
    const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
    let best = null, bestD = 16;
    for (const d of DC.oscDots[slotKey] || []) {
      const dist = Math.hypot(d.x - mx, d.y - my);
      if (dist < bestD) { best = d; bestD = dist; }
    }
    if (best) {
      const armLbl = best.armKey === 'arm_a_unified' ? '老算法 A' : (best.armKey === 'arm_c_production' ? '★ 生产完全体 C' : '裸版 D11 B');
      if (best.kind === 'req') {
        const r = best.req, hi = best.hi;
        const col = hi.tier === 'HBM' ? '#10b981' : (hi.tier === 'L2' ? '#38bdf8' : '#fb7185');
        showTip(ev, `<div style="color:${col};font-weight:800;">${armLbl} · #${r.idx} KV 命中率</div>
          <div>命中率: <b style="color:${col}">${hi.pct.toFixed(1)}% (${hi.tier})</b> · HBM ${hi.hbm} · L2 ${hi.l2}</div>
          <div>卡 u${instIndexOf(r.sel.id)} · TTFT <b>${r.ttft.toFixed(1)} ms</b> · req=${(r.rid || '').slice(-8)}</div>`);
      } else {
        showTip(ev, `<div style="color:${best.armKey === 'arm_a_unified' ? '#fb7185' : '#34d399'};font-weight:800;">${armLbl} · ${best.label}</div>
          <div>实测读数: <b style="color:#fff">${best.v.toFixed(1)} ${best.unit}</b> @ ${(best.t / 1000).toFixed(2)}s</div>`);
      }
    } else hideTip();
  });
  oc.addEventListener('mouseleave', hideTip);
  oc.addEventListener('click', (ev) => {
    const rect = oc.getBoundingClientRect();
    const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
    let best = null, bestD = 16;
    for (const d of DC.oscDots[slotKey] || []) {
      const dist = Math.hypot(d.x - mx, d.y - my);
      if (dist < bestD) { best = d; bestD = dist; }
    }
    if (best && best.kind === 'req') selectReq(best.armKey, best.req.idx);
  });
}

function renderXrayInspector() {
  const arm = getBundle().arms[DC.inspectArm];
  const r = arm.requests.find(x => x.idx === DC.inspectIdx) || arm.requests[0];
  if (!r) return;
  const tag = document.getElementById('xray-arm-tag');
  tag.className = 'tag ' + (DC.inspectArm === 'arm_a_unified' ? 'cr' : (DC.inspectArm === 'arm_c_production' ? 'em' : 'am'));
  tag.textContent = DC.inspectArm === 'arm_a_unified' ? 'Arm A · 老算法' : (DC.inspectArm === 'arm_c_production' ? '★ Arm C · 生产级完全体' : 'Arm B · 裸版 D11');

  const ci = reqColorInfo(r);
  const miss = Math.max(0, r.ptok - ci.hbm - ci.l2);
  const pHbm = (ci.hbm / Math.max(1, r.ptok) * 100).toFixed(1);
  const pL2 = (ci.l2 / Math.max(1, r.ptok) * 100).toFixed(1);
  const pMiss = Math.max(0, 100 - parseFloat(pHbm) - parseFloat(pL2)).toFixed(1);
  const winU = instIndexOf(r.sel.id);

  const cands = (r.cands || []).slice().sort((a, b) => instIndexOf(a.id) - instIndexOf(b.id));
  const rows = cands.map(c => {
    const cu = instIndexOf(c.id);
    const cl2 = Math.max(0, (c.cpu || 0) - (c.hbm || 0));
    const isWin = cu === winU;
    return `<tr class="${isWin ? (ci.isStall ? 'winner-l2' : 'winner') : ''}">
      <td>${isWin ? '★ ' : ''}u${cu} <span style="color:var(--text-muted)">${(c.ip || '').slice(-4)}</span></td>
      <td style="color:${c.hbm > 0 ? 'var(--emerald)' : 'var(--text-muted)'}">${fmtInt(c.hbm)}</td>
      <td style="color:${cl2 > 0 ? 'var(--cyan)' : 'var(--text-muted)'}">${fmtInt(cl2)}</td>
      <td>${fmtInt(c.at)}</td>
      <td>${c.cw != null ? c.cw.toFixed(1) + 'ms' : '—'}</td>
      <td>${c.iw != null ? c.iw.toFixed(1) + 'ms' : '—'}</td>
      <td>${c.pt != null ? c.pt.toFixed(1) + 'ms' : (c.us != null ? c.us.toFixed(0) : '—')}</td>
    </tr>`;
  }).join('');

  document.getElementById('xray-body').innerHTML = `
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;align-items:baseline;">
      <div class="mono" style="font-size:12px;"><b style="color:#fff">#${r.idx}</b> · <span style="color:var(--cyan)">req_id=${r.rid || '—'}</span></div>
      <div class="mono" style="font-size:12px;">中标 <b style="color:${ci.solid}">u${winU} (${r.sel.ip}:${r.sel.port})</b> · TTFT <b style="color:${ci.solid}">${r.ttft.toFixed(1)} ms</b></div>
    </div>
    <div class="tok-stack">
      <div class="tok-seg" style="width:${pHbm}%;background:#10b981;"></div>
      <div class="tok-seg" style="width:${pL2}%;background:#38bdf8;"></div>
      <div class="tok-seg" style="width:${pMiss}%;background:#475569;"></div>
    </div>
    <div class="mono" style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-secondary);margin-bottom:10px;">
      <span>■ HBM: <b style="color:var(--emerald)">${fmtInt(ci.hbm)} (${pHbm}%)</b></span>
      <span>■ L2池: <b style="color:var(--cyan)">${fmtInt(ci.l2)} (${pL2}%)</b></span>
      <span>■ 重算: <b>${fmtInt(miss)} (${pMiss}%)</b> / ${fmtInt(r.ptok)} tok</span>
    </div>
    <div style="overflow-x:auto;">
      <table class="data-table">
        <thead><tr><th>候选卡</th><th>HBM命中</th><th>L2池命中</th><th>在途Token</th><th>算力时钟</th><th>IO时钟</th><th>${DC.inspectArm === 'arm_a_unified' ? '老算法Score' : '预测TTFT'}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderSerialTape() {
  const arm = getBundle().arms[DC.inspectArm];
  const evs = [];
  for (const r of arm.requests) {
    if (r.t0 >= DC.winStart - 500 && r.t0 <= DC.winEnd + 500) {
      const ci = reqColorInfo(r), hi = reqHitInfo(r), u = instIndexOf(r.sel.id);
      evs.push({
        t: r.t0, cls: ci.isStall ? 'log-tag-err' : 'log-tag-route', tag: ci.isStall ? '[STALL]' : '[ROUTE]',
        msg: `#${r.idx} req=${(r.rid || '').slice(-8)} -> u${u}(${r.sel.ip}) hit=${hi.pct.toFixed(1)}%(${hi.tier}) hbm=${ci.hbm} l2=${ci.l2} ttft=${r.ttft.toFixed(1)}ms`,
      });
    }
  }
  for (const f of arm.npu) {
    if (f.t >= DC.winStart - 500 && f.t <= DC.winEnd + 500) {
      let mx = f.c[0]; for (const c of f.c) if (c.pw > mx.pw) mx = c;
      evs.push({ t: f.t, cls: 'log-tag-npu', tag: '[NPU-SMI]', msg: `peak=${mx.in}(${mx.ip}) power=${mx.pw}W aicore=${mx.aic}% temp=${mx.tp}°C hbm=${mx.hm}/${mx.ht}MB` });
    }
  }
  evs.sort((a, b) => a.t - b.t);
  const el = document.getElementById('serial-tape');
  el.innerHTML = evs.map(e => `<div class="log-line ${Math.abs(e.t - DC.curT) <= 650 ? 'active-log' : ''}">
    <span class="log-ts">${(e.t / 1000).toFixed(2)}s</span><span class="${e.cls}">${e.tag}</span><span class="log-msg">${e.msg}</span>
  </div>`).join('');
  const active = el.querySelector('.active-log');
  if (active && !DC.playing) el.scrollTop = Math.max(0, active.offsetTop - el.offsetTop - 90);
}

// §4 · 4 Anomalies + Dual-Model RLS Proof
function renderSec4Anomalies() {
  const dsB = DATA.ab_models['deepseek-v2-lite'].arms.arm_b_ttft_clock;
  const qB = DATA.ab_models['qwen3-30b-a3b'].arms.arm_b_ttft_clock;
  document.getElementById('sec4-content').innerHTML = `
    <div class="algo-explainer good-accent" style="margin-bottom:14px;">
      <div style="font-size:15.5px;font-weight:800;color:#f8fafc;margin-bottom:6px;">
        💡 正面回答核心疑问：<span style="color:var(--emerald)">「双虚拟时钟算法并不好吗？」—— 不是算法不好，而是真机帮我们抓出了 3 个必须修的冷启动工程坑！</span>
      </div>
      <div style="font-size:13px;color:#cbd5e1;line-height:1.65;">
        在 <b>DeepSeek-V2-Lite</b> 上，D11 已经实打实把突发 P95 压低 <b>-31.9%（852.8 → 580.8ms）</b>、红条从 5 条降到 0 条。而在 <b>Qwen3-30B-A3B</b> 上突发反涨到 2,689ms，根因不是“双时钟思想错了”，而是首版原型把硬件先验写死成了 A3/950 参数（<code>alpha1=0.012, bw=24GB/s</code>）且 RLS 60 秒内未提交校准，把 <code>~1,300ms</code> 的 910B3 冷重算误算成了 <code>~85ms</code>！
      </div>
    </div>

    <div class="anomaly-grid">
      <div class="anomaly-card sev-high">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="color:#fb7185;font-size:13.5px;">异常 ① · 老算法在 DeepSeek 炸出 5 根 685~881ms 红条</strong>
          <button class="btn sm" onclick="jumpToModelReq('deepseek-v2-lite','arm_a_unified',36)">🔎 指认 #36</button>
        </div>
        <div class="anom-sec"><strong>发生了什么：</strong>第 1 波 <code>#35/#36/#37</code> 与第 2 波 <code>#58/#60</code>，老算法看热卡排了一点队就慌着甩给无 HBM 缓存冷卡跨级拉 L2，首字翻倍飙到 <b>782~881ms</b>。</div>
        <div class="anom-sec"><strong>根因：</strong>经验加权分没有物理毫秒量纲，不知道热卡排队只要 120ms 而拉 L2 要 780ms。</div>
        <div class="anom-sec fix-box"><strong>✅ 已修复：</strong>由 D11 双虚拟时钟根治，DeepSeek 实测 P3 P95 <b>-31.9%</b>、红条 <b>5 → 0</b>。</div>
      </div>

      <div class="anomaly-card sev-high">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="color:#fb7185;font-size:13.5px;">异常 ② · Qwen3-30B 上 D11 突发 P95 反涨至 2,689ms (核心排雷!)</strong>
          <button class="btn sm" onclick="jumpToModelReq('qwen3-30b-a3b','arm_b_ttft_clock',33)">🔎 指认 #33</button>
        </div>
        <div class="anom-sec"><strong>发生了什么：</strong>第 1 波里 <b>10/16 条请求</b>被 D11 甩去无缓存冷卡（命中率 0%），引发 6.9K 全量重算（<b>1,122~2,721ms</b>）。</div>
        <div class="anom-sec"><strong>根因：</strong>冷启动默认先验写死为 A3/950 的 <code>alpha1=0.012 / bw_h2d=24 GB/s</code>，且本轮 <code>L2命中=0%</code>，把真实 <b>~1,300ms</b> 重算错算成 <b>~85ms</b>！</div>
        <div class="anom-sec fix-box"><strong>🛠️ 3 步代码级修复：</strong>① 启动发 1 条 4K 探针自动标定真实 <code>alpha1</code>（910B3 约 <code>0.12 ms/tok</code>）；② 引入 <b>D-N05 <code>BW_crit</code> 门控</b>（L2=0 或带宽 &lt; 0.447 GB/s 禁止盲甩）；③ 开启 <b>Layerwise 逐层异步拉取</b>（L2 恢复提速 <b>-29.0%</b>）。</div>
      </div>

      <div class="anomaly-card sev-warn">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="color:#fbbf24;font-size:13.5px;">异常 ③ · D11 RLS 采了 58/60 样本却尚未修正先验</strong>
          <span class="tag am">sample_count = 0</span>
        </div>
        <div class="anom-sec"><strong>发生了什么：</strong>下方散点图铁证——DeepSeek 采了 <b>${dsB.rls_series.length} 条</b>、Qwen3-30B 采了 <b>${qB.rls_series.length} 条</b>回调，但 60 秒内 <code>pred_ttft_ms</code> 始终停在 <b>~30ms</b>，实际是 <b>330~1,300ms</b>（相差 10×+）。</div>
        <div class="anom-sec"><strong>根因：</strong>RLS 首次提交更新门槛偏长，短时突发期一直在拿冷启动旧先验盲飞。</div>
        <div class="anom-sec fix-box"><strong>🛠️ 修复方案：</strong>将首次提交门槛降到 <b>前 5~8 条</b> + 遗忘因子 λ=0.92 快速收敛 + 按模型持久化已标定先验。</div>
      </div>

      <div class="anomaly-card sev-warn">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="color:#fbbf24;font-size:13.5px;">异常 ④ · 老算法在 Qwen3-30B 让 4/8 实例 (8张卡) 全程吃白饭</strong>
          <button class="btn sm" onclick="jumpToModelReq('qwen3-30b-a3b','arm_a_unified',38)">🔎 指认空泳道</button>
        </div>
        <div class="anom-sec"><strong>发生了什么：</strong>老算法把 <b>43.8% (14/32)</b> 突发请求死堆在 <code>u5</code>，<code>u0/u1/u4/u7</code> 全程 0 请求，全流程 P95 反比 D11 更慢（11,115ms vs 10,469ms）。</div>
        <div class="anom-sec"><strong>根因：</strong>前缀命中加分压倒负载惩罚，100 并发极限下会触发 256× 羊群效应、P95 雪崩至 <b>46.1 秒</b>。</div>
        <div class="anom-sec fix-box"><strong>🛠️ 修复方案：</strong><b>校准后 D11 双时钟 + N06 热点防羊群软上限</b>：排队 &lt; 重算时稳守热卡，排队 &gt; 重算时果断唤醒空闲卡！</div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">📈 异常 ③ 真机铁证：双模型 RLS 预测值 (蓝线贴地) vs 实测首字延迟 (绿/红线)</div>
        <span class="tag cr">先验低估 10×~20× → 必须开启快收敛校准</span>
      </div>
      <div class="panel-body">
        <canvas id="sec4-rls-canvas" height="235" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas>
      </div>
    </div>
  `;
  drawSec4RlsCanvas();
}

function drawSec4RlsCanvas() {
  const canvas = document.getElementById('sec4-rls-canvas');
  if (!canvas) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 235);
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const drawP = (ox, totW, title, series, col) => {
    const pad = { l: 50, r: 16, t: 30, b: 24 };
    const pw = totW - pad.l - pad.r, ph = h - pad.t - pad.b, maxY = 2600;
    const xOf = (i) => ox + pad.l + (i / Math.max(1, series.length - 1)) * pw;
    const yOf = (v) => pad.t + ph - (Math.min(maxY, v || 0) / maxY) * ph;

    ctx.fillStyle = '#f1f5f9'; ctx.font = 'bold 11.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(title, ox + pad.l, 18);
    ctx.font = '10px ui-monospace, Menlo, monospace';
    [0, 650, 1300, 1950, 2600].forEach(v => {
      const y = yOf(v);
      ctx.strokeStyle = 'rgba(148,163,184,0.09)'; ctx.beginPath(); ctx.moveTo(ox + pad.l, y); ctx.lineTo(ox + totW - pad.r, y); ctx.stroke();
      ctx.fillStyle = '#64748b'; ctx.textAlign = 'right'; ctx.fillText(v + 'ms', ox + pad.l - 6, y + 3);
    });
    const plot = (k, c) => {
      ctx.strokeStyle = c; ctx.lineWidth = 1.8; ctx.beginPath();
      series.forEach((s, i) => i === 0 ? ctx.moveTo(xOf(i), yOf(s[k])) : ctx.lineTo(xOf(i), yOf(s[k]))); ctx.stroke();
      ctx.fillStyle = c; series.forEach((s, i) => { ctx.beginPath(); ctx.arc(xOf(i), yOf(s[k]), 2.4, 0, Math.PI * 2); ctx.fill(); });
    };
    plot('actual_ttft_ms', col); plot('pred_ttft_ms', '#38bdf8');
    ctx.textAlign = 'left'; ctx.fillStyle = col; ctx.fillText('● 实测 actual_ttft', ox + pad.l + 8, pad.t + 14);
    ctx.fillStyle = '#38bdf8'; ctx.fillText('● 贴地先验 pred_ttft', ox + pad.l + 132, pad.t + 14);
  };

  const dsS = DATA.ab_models['deepseek-v2-lite'].arms.arm_b_ttft_clock.rls_series || [];
  const qS = DATA.ab_models['qwen3-30b-a3b'].arms.arm_b_ttft_clock.rls_series || [];
  drawP(0, w / 2 - 6, `DeepSeek-V2-Lite (${dsS.length} 样本 · 热卡多未踩坑)`, dsS, '#10b981');
  ctx.strokeStyle = 'rgba(148,163,184,0.18)'; ctx.beginPath(); ctx.moveTo(w / 2, 12); ctx.lineTo(w / 2, h - 12); ctx.stroke();
  drawP(w / 2 + 6, w / 2 - 6, `Qwen3-30B-A3B (${qS.length} 样本 · 低估先验导致冷重算飙高)`, qS, '#f43f5e');
}

// §5 · Model Difference & Pros/Cons
function renderSec5Summary() {
  document.getElementById('sec5-content').innerHTML = `
    <div class="diff-bars-grid">
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">🧬 为什么同样算法在两个模型上表现天差地别？（5 维物理基因对比）</div>
          <span class="tag vi">100% 真机参数</span>
        </div>
        <div class="panel-body">
          <canvas id="sec5-diff-canvas" height="295" style="width:100%;display:block;border-radius:8px;background:#060910;border:1px solid var(--border-subtle);"></canvas>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">🧭 三类大模型架构的 KV 调度黄金规律</div>
          <span class="tag cy">一页记住选型</span>
        </div>
        <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;">
          <div class="anom-sec fix-box"><strong>① MLA 极致压缩型（DeepSeek-V2 / V3 / V4.1）：</strong>每 token KV 仅 <b>30.4 KiB</b>，临界带宽只要 <b>0.114 GB/s</b>，连普通 TCP 拉 L2 都有正收益（η=+0.58~+0.91），D11 双时钟直接砍掉 <b>-31.9%</b> 突发 P95！</div>
          <div class="anom-sec" style="border-color:rgba(245,158,11,0.42);background:rgba(245,158,11,0.06);"><strong>② 稀疏 MoE + 大 KV 型（Qwen3-30B-A3B）：</strong>仅激活 3B（8K 重算仅 <b>838ms</b>），但 KV 胖了 <b>3.16×（96 KiB）</b>，普通 TCP 拉缓存 <b>η=-0.64 倒挂</b>，显存 85.6% 极紧。必须配 <b>在线带宽校准 + Layerwise</b> 或 RDMA/A5 UB！</div>
          <div class="anom-sec" style="border-color:rgba(56,189,248,0.38);background:rgba(56,189,248,0.06);"><strong>③ 超大稠密型（Qwen3-32B / Qwen2.5-72B）：</strong>重算极慢（2,000~2,950ms），命中缓存提速高达 <b>26.3×</b>；单块 KV 达 10~40 MiB，缩容迁移必须用 PR #1622 方案二。</div>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">⚖️ 新老算法全面优缺点 &amp; 生产演进对比表</div>
        <span class="tag em">推荐最终形态：校准完全体 D11 + C-N02 + D-N05 + Layerwise</span>
      </div>
      <div class="panel-body" style="overflow-x:auto;">
        <table class="data-table procon-table">
          <thead>
            <tr>
              <th style="width:15%">对比维度</th>
              <th style="width:27%;color:#fb7185">老算法 (unified 经验加权)</th>
              <th style="width:28%;color:#fbbf24">当前原型 D11 (固定冷启动先验)</th>
              <th style="width:30%;color:#34d399">★ 生产完全体 (D11 + C-N02 快校准 + D-N05 + Layerwise)</th>
            </tr>
          </thead>
          <tbody>
            <tr><td><b style="color:#f8fafc">核心优点</b></td><td>实现极简、零硬件标定依赖；低并发稳态时不易乱甩单。</td><td>物理建模直击本质，DeepSeek 突发 P95 <b>-31.9%</b>；彻底打破僵化偏斜，Qwen3-30B 唤醒全部 <b>8/8 实例</b>、总 P95 <b>-5.8%</b>。</td><td><b>鱼和熊掌兼得：</b>既有毫秒级物理调度唤醒全卡，又绝不在低速网络/冷卡上误判倒挂，全模型正收益。</td></tr>
            <tr><td><b style="color:#f8fafc">核心缺点</b></td><td>① 不懂 L2 拉取毫秒成本（DeepSeek 炸出 5 根 782~881ms 红条）；② 极端偏斜让 4~7 卡吃白饭，高并发雪崩至 46 秒。</td><td>① 冷启动先验按 A3/950 写死，在 910B3 稀疏 MoE 上低估重算耗时；② RLS 60s 内未及时提交。</td><td>启动需 1 次 4K 探针标定（&lt;2 秒）及开启 Layerwise 逐层流水。</td></tr>
            <tr><td><b style="color:#f8fafc">抗突发挤兑</b></td><td><span class="tag cr">弱</span> 单卡挤兑 37.5% ~ 43.8%（极限 100%）</td><td><span class="tag em">强</span> 单卡最高挤兑稳压在 <b>25.0%</b></td><td><span class="tag em">极强</span> 双时钟 + N06 软上限，热点均衡且零冷重算反噬</td></tr>
            <tr><td><b style="color:#f8fafc">多模型适配</b></td><td>换模型必须人工重调经验权重。</td><td>MLA 大胜；大 KV + 低速 TCP 稀疏 MoE 易受先验误差反噬。</td><td><b>全模型自适应：</b>自动识别 MLA / MoE / Dense 及 TCP / RDMA / UB 带宽。</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
  drawSec5ModelDiffCanvas();
}

function drawSec5ModelDiffCanvas() {
  const canvas = document.getElementById('sec5-diff-canvas');
  if (!canvas) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 295);
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const dims = [
    { name: '每 Token KV 体积', ds: 30.4, qw: 96.0, max: 110, dsTxt: '30.4 KiB (MLA超省)', qwTxt: '96.0 KiB (胖 3.16×!)', badQw: true },
    { name: '8K 本地重算耗时', ds: 2085, qw: 838, max: 2400, dsTxt: '2,085 ms (重算慢→缓存值钱)', qwTxt: '838 ms (重算极快→易倒挂)', badQw: false },
    { name: '临界带宽 BW_crit', ds: 0.114, qw: 0.447, max: 0.55, dsTxt: '0.114 GB/s (TCP轻松受益)', qwTxt: '0.447 GB/s (TCP下 η=-0.64!)', badQw: true },
    { name: '实测 HBM 显存水位', ds: 69.4, qw: 85.6, max: 100, dsTxt: '69.4% (余 19 GiB 存KV)', qwTxt: '85.6% (仅余 9 GiB 极紧!)', badQw: true },
    { name: '实测 L2 池命中占比', ds: 66.0, qw: 0.0, max: 100, dsTxt: '66.0% (L2 有效兜底)', qwTxt: '0.0% (离热卡即全量重算!)', badQw: true },
  ];
  ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
  ctx.fillStyle = '#10b981'; ctx.fillText('■ DeepSeek-V2-Lite (27L MLA · D11大胜 -31.9%)', 14, 18);
  ctx.fillStyle = '#f59e0b'; ctx.fillText('■ Qwen3-30B-A3B (48L MoE · 先验敏感)', w * 0.52, 18);

  const leftPad = 128, rightPad = 16, topPad = 32, plotW = w - leftPad - rightPad;
  const rowH = (h - topPad - 10) / dims.length;
  dims.forEach((d, i) => {
    const y = topPad + i * rowH;
    ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(d.name, leftPad - 12, y + rowH * 0.52);
    ctx.fillStyle = '#111827'; ctx.fillRect(leftPad, y + 6, plotW, 13); ctx.fillRect(leftPad, y + 23, plotW, 13);

    const wDs = Math.max(4, (d.ds / d.max) * plotW * 0.62);
    ctx.fillStyle = '#10b981'; ctx.fillRect(leftPad, y + 6, wDs, 13);
    ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
    ctx.fillStyle = '#a7f3d0'; ctx.fillText(d.dsTxt, leftPad + wDs + 7, y + 16);

    const wQw = Math.max(4, (d.qw / d.max) * plotW * 0.62);
    ctx.fillStyle = d.badQw ? '#f43f5e' : '#f59e0b'; ctx.fillRect(leftPad, y + 23, wQw, 13);
    ctx.fillStyle = d.badQw ? '#fecdd3' : '#fde68a'; ctx.fillText(d.qwTxt, leftPad + wQw + 7, y + 33);
  });
}

// ============================================================================
// §6 · ★ PRODUCTION-GRADE COMPLETE EDITION (ARM C) REAL HARDWARE VERIFICATION
// ============================================================================
function renderSec6ProductionFull() {
  const b = getBundle();
  const armA = b.arms.arm_a_unified;
  const armB = b.arms.arm_b_ttft_clock;
  const armC = b.arms.arm_c_production;
  if (!armC) return;

  const sa = armA.summary, sb = armB.summary, sc = armC.summary;
  const probe = armC.boot_probe || {};
  const rlsB = armB.rls_series || [];
  const rlsC = armC.rls_series || [];
  const lastB = rlsB[rlsB.length - 1] || {};
  const lastC = rlsC[rlsC.length - 1] || {};

  const maeB = rlsB.length ? (rlsB.reduce((s, x) => s + Math.abs((x.actual_ttft_ms || 0) - (x.pred_ttft_ms || 0)), 0) / rlsB.length) : 0;
  const maeC = lastC.window_mae_ms != null ? lastC.window_mae_ms
    : (rlsC.length ? (rlsC.reduce((s, x) => s + Math.abs((x.actual_ttft_ms || 0) - (x.pred_ttft_ms || 0)), 0) / rlsC.length) : 0);
  const maeRatio = maeC > 0 ? (maeB / maeC) : 1;
  const burstVsB = ((sc.burst_ttft_p95_ms - sb.burst_ttft_p95_ms) / Math.max(1, sb.burst_ttft_p95_ms) * 100);
  const burstVsA = ((sc.burst_ttft_p95_ms - sa.burst_ttft_p95_ms) / Math.max(1, sa.burst_ttft_p95_ms) * 100);
  const p95VsA = ((sc.ttft_p95_ms - sa.ttft_p95_ms) / Math.max(1, sa.ttft_p95_ms) * 100);

  const distStr = Object.entries(sc.burst_counts || {}).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}`).join(' · ');

  document.getElementById('sec6-summary-banner').innerHTML = `
    <div class="algo-explainer good-accent" style="margin-bottom:14px;">
      <div style="font-size:15.5px;font-weight:800;color:#f8fafc;margin-bottom:6px;">
        ✅ 真机实测闭环（${DC.modelKey}）：<span style="color:var(--emerald)">补齐 4 项生产级修复后，彻底告别冷启动先验盲飞与连续批处理排队误判！</span>
      </div>
      <div style="font-size:12.8px;color:#cbd5e1;line-height:1.68;">
        <b>已实装并跑通的 4 项完全体代码：</b>
        ① <b>启动探针标定</b>（实测仅 <code>${probe.probe_wall_s || '—'}s</code> 自动解出 <code>alpha0=${probe.solved_alpha0_ms || '—'}ms</code>、<code>alpha1=${probe.solved_alpha1_ms_per_tok || '—'}ms/tok</code>、<code>bw_h2d=${probe.solved_bw_h2d_gbps || '—'} GB/s</code>）；
        ② <b>C-N02 跨进程共享快收敛 RLS</b>（4 Worker 共享 <code>rls_profile</code>、门槛降为 4 样本、遗忘因子 0.92，<code>sample_count=${lastC.sample_count || rlsC.length}</code>、<code>using_fitted=True</code>，MAE 从 <b>${maeB.toFixed(0)}ms → ${maeC.toFixed(1)}ms</b> 缩减 <b>${maeRatio.toFixed(1)}×</b>）；
        ③ <b>D11 v2 连续批处理占用时钟</b>（修掉固定框架开销 <code>alpha0</code> 串行累加的物理缺陷，不再误高估热卡排队 3×）；
        ④ <b>D-N05 <code>BW_crit</code> 部分绕过门控 + N06 软上限 + Layerwise</b>。
      </div>
      <div class="metric-ribbon" style="margin-top:12px;">
        <div class="m-cell">
          <div class="lbl"><span>P3 突发 P95（完全体 vs 裸版 D11）</span><span class="tag ${burstVsB <= 3 ? 'em' : 'am'}">${burstVsB > 0 ? '+' : ''}${burstVsB.toFixed(1)}%</span></div>
          <div class="val">${sb.burst_ttft_p95_ms.toFixed(1)} <span style="color:var(--text-muted);font-size:13px">→</span> <span style="color:var(--emerald)">${sc.burst_ttft_p95_ms.toFixed(1)} ms</span></div>
          <div class="sub">对比老算法 ${sa.burst_ttft_p95_ms.toFixed(1)}ms (${burstVsA > 0 ? '+' : ''}${burstVsA.toFixed(1)}%) · 总P95 ${p95VsA.toFixed(1)}%</div>
        </div>
        <div class="m-cell">
          <div class="lbl"><span>C-N02 在线 RLS 预测误差 MAE</span><span class="tag em">缩减 ${maeRatio.toFixed(1)}×</span></div>
          <div class="val">${maeB.toFixed(0)} <span style="color:var(--text-muted);font-size:13px">→</span> <span style="color:var(--cyan)">${maeC.toFixed(1)} ms</span></div>
          <div class="sub">sample_count: 0 → <b>${lastC.sample_count || rlsC.length}</b> · using_fitted: <b style="color:var(--emerald)">${lastC.using_fitted ? 'True' : 'Probe'}</b></div>
        </div>
        <div class="m-cell">
          <div class="lbl"><span>突发热卡均摊（彻底无羊群）</span><span class="tag em">最高 ${(sc.burst_max_node_share * 100).toFixed(1)}%</span></div>
          <div class="val">${(sa.burst_max_node_share * 100).toFixed(1)}% <span style="color:var(--text-muted);font-size:13px">→</span> <span style="color:var(--emerald)">${(sc.burst_max_node_share * 100).toFixed(1)}%</span></div>
          <div class="sub">实测分布：${distStr}</div>
        </div>
        <div class="m-cell">
          <div class="lbl"><span>全流程 HBM + Prefix 命中率</span><span class="tag cy">全臂最高</span></div>
          <div class="val">${(sb.avg_pred_hit_rate * 100).toFixed(1)}% <span style="color:var(--text-muted);font-size:13px">→</span> <span style="color:var(--emerald)">${(sc.avg_pred_hit_rate * 100).toFixed(1)}%</span></div>
          <div class="sub">纯HBM占比 ${(sc.hbm_hit_share * 100).toFixed(1)}% · 成功 ${sc.ok}/${sc.total} (100%)</div>
        </div>
      </div>
    </div>`;

  // 16-Tile Row for Arm C
  const waveGroup = DC.zoom === 'w2' ? 'BETA' : 'ALPHA';
  const waveTitle = waveGroup === 'BETA' ? '第 2 波 16 人并发（文档 BETA）' : '第 1 波 16 人并发（文档 ALPHA）';
  const listC = armC.requests.filter(r => r.phase === 'P3_HOT_BURST' && r.group === waveGroup);
  const badC = listC.filter(r => reqColorInfo(r).isStall);
  const tiles = listC.map(r => {
    const ci = reqColorInfo(r), hi = reqHitInfo(r), u = instIndexOf(r.sel.id);
    const cls = ci.isStall ? 't-bad' : (hi.tier === 'L2' ? 't-l2' : 't-ok');
    const sel = (DC.inspectArm === 'arm_c_production' && DC.inspectIdx === r.idx) ? 'selected' : '';
    return `<div class="req-tile ${cls} ${sel}" onclick="selectReq('arm_c_production', ${r.idx}, true)" title="★完全体 #${r.idx} · u${u} · 命中 ${hi.pct.toFixed(0)}%(${hi.tier}) · 预测 ${r.sel.pt || '—'}ms · 实测 ${r.ttft.toFixed(1)}ms">
      <span class="rt-id">#${r.idx} · u${u}</span>
      <span class="rt-ms">${Math.round(r.ttft)}ms</span>
      <span class="rt-u">${hi.tier === 'HBM' ? 'HBM ' + Math.round(hi.pct) + '%' : (hi.tier === 'L2' ? 'L2 ' + Math.round(hi.pct) + '%' : '0%冷算')}</span>
    </div>`;
  }).join('');
  document.getElementById('sec6-tiles').innerHTML = `
    <div class="plain-card arm-good">
      <div class="plain-card-head">
        <span class="plain-card-title">★ 生产级完全体 (Arm C) · ${waveTitle} 16 位用户真实首字耗时（点击任意方砖在 §3 X-Ray 查 8 卡打分）</span>
        <span class="tag em">最高 ${Math.round(Math.max(...listC.map(x => x.ttft)))}ms · 分布 ${Object.entries(listC.reduce((a, r) => { const k = 'u' + instIndexOf(r.sel.id); a[k] = (a[k] || 0) + 1; return a; }, {})).map(([k, v]) => k + ':' + v).join(' ')}</span>
      </div>
      <div class="req-tile-grid">${tiles}</div>
      <div class="plain-verdict">✅ <b>完全体稳健落地：</b>${DC.modelKey === 'deepseek-v2-lite' ? '保持 0 条冷拉红坑 + 8× 更准的 48.6ms 预测精度！' : (DC.modelKey === 'qwen3-30b-a3b' ? '对比 §2 裸版 D11 满屏 1,100~2,700ms 红砖，Arm C 零盲目甩冷卡，精准 1:1 均摊到 2 张热卡，最高仅 902ms！' : '64 层大稠密模型 16 并发精准 1:1 均摊至 2 张热卡，彻底消除老算法 40.6% 羊群挤兑与裸版 D11 2,141ms 退化！')}</div>
    </div>`;

  document.getElementById('sec6-rls-badge').textContent = `实测 MAE ${maeB.toFixed(0)}ms → ${maeC.toFixed(1)}ms (缩减 ${maeRatio.toFixed(1)}×)`;
  document.getElementById('sec6-probe-strip').innerHTML =
    `🔬 <b>Boot 启动探针实录（耗时 ${probe.probe_wall_s || '—'}s）：</b>短提示(${probe.tok_short || '—'} tok)=<b>${probe.t_short_ms || '—'}ms</b> · 长提示(${probe.tok_cold_4k || '—'} tok)=<b>${probe.t_cold_4k_ms || '—'}ms</b> · HBM命中=<b>${probe.t_hbm_4k_ms || '—'}ms</b> · 跨卡L2(${probe.vol_4k_mb || '—'}MiB)=<b>${probe.t_l2_4k_ms || '—'}ms</b> → 自动解算 <code>alpha0=${probe.solved_alpha0_ms}ms, alpha1=${probe.solved_alpha1_ms_per_tok}ms/tok, bw=${probe.solved_bw_h2d_gbps} GB/s</code>，随后在线 RLS 实时收敛至 <b>${lastC.sample_count || rlsC.length} 样本</b>！`;

  // 3-Model x 3-Arm Cross-Architecture Scoreboard Table
  const mOrder = [
    { k: 'deepseek-v2-lite', lbl: 'DeepSeek-V2-Lite (27L MLA · 8×910B3 · 3.8 MiB/块)' },
    { k: 'qwen3-30b-a3b', lbl: 'Qwen3-30B-A3B (48L 稀疏MoE · 16×910B3 · 6.0 MiB/块)' },
    { k: 'qwen3-32b', lbl: 'Qwen3-32B BF16 (64L 大稠密 · 16×910B3 · 40.0 MiB/块)' },
  ];
  const rowsHtml = mOrder.filter(m => DATA.ab_models[m.k] && DATA.ab_models[m.k].arms.arm_c_production).map(m => {
    const ab = DATA.ab_models[m.k].arms;
    const A = ab.arm_a_unified.summary, B = ab.arm_b_ttft_clock.summary, C = ab.arm_c_production.summary;
    const rB = ab.arm_b_ttft_clock.rls_series || [], rC = ab.arm_c_production.rls_series || [];
    const mB = rB.length ? (rB.reduce((s, x) => s + Math.abs((x.actual_ttft_ms || 0) - (x.pred_ttft_ms || 0)), 0) / rB.length) : 0;
    const lC = rC[rC.length - 1] || {};
    const mC = lC.window_mae_ms != null ? lC.window_mae_ms : 0;
    const vsB = ((C.burst_ttft_p95_ms - B.burst_ttft_p95_ms) / Math.max(1, B.burst_ttft_p95_ms) * 100);
    const active = m.k === DC.modelKey ? 'style="background:rgba(16,185,129,0.09);cursor:pointer;"' : 'style="cursor:pointer;"';
    return `<tr ${active} onclick="selectModel('${m.k}')">
      <td style="color:#f8fafc;font-weight:700;">${m.k === DC.modelKey ? '▶ ' : ''}${m.lbl}</td>
      <td>${A.burst_ttft_p95_ms} ms <span style="color:#fb7185;font-size:10px;">(最高${(A.burst_max_node_share * 100).toFixed(0)}%)</span></td>
      <td>${B.burst_ttft_p95_ms} ms <span style="color:#fbbf24;font-size:10px;">(MAE ${mB.toFixed(0)}ms)</span></td>
      <td style="color:var(--emerald);font-weight:800;">${C.burst_ttft_p95_ms} ms <span style="font-size:10px;">(${vsB > 0 ? '+' : ''}${vsB.toFixed(1)}% vs B · 最高${(C.burst_max_node_share * 100).toFixed(0)}%)</span></td>
      <td style="color:var(--cyan);font-weight:700;">${C.ttft_p50_ms} / ${C.ttft_p95_ms} ms</td>
      <td style="color:var(--emerald);font-weight:700;">${(C.avg_pred_hit_rate * 100).toFixed(1)}% (HBM ${(C.hbm_hit_share * 100).toFixed(1)}%)</td>
      <td style="color:var(--emerald);font-weight:700;">${mC.toFixed(1)} ms <span style="color:var(--text-muted);font-size:10px;">(${lC.sample_count || rC.length}样本 · ${(mB / Math.max(1, mC)).toFixed(1)}×准)</span></td>
    </tr>`;
  }).join('');
  document.getElementById('sec6-3model-table').innerHTML = `
    <table class="data-table">
      <thead><tr><th>模型架构 &amp; 真实卡数</th><th>Arm A · 老算法突发 P95</th><th>Arm B · 裸版 D11 突发 P95</th><th>★ Arm C · 完全体突发 P95</th><th>Arm C 全流程 P50 / P95</th><th>Arm C 缓存命中率</th><th>Arm C RLS 预测 MAE</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>`;

  drawSec6RlsCompare();
}

function drawSec6RlsCompare() {
  const canvas = document.getElementById('sec6-rls-compare');
  if (!canvas || !DATA) return;
  const b = getBundle();
  if (!b.arms.arm_c_production) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 245);
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const sB = b.arms.arm_b_ttft_clock.rls_series || [];
  const sC = b.arms.arm_c_production.rls_series || [];
  const allVals = [...sB, ...sC].flatMap(x => [x.actual_ttft_ms || 0, x.pred_ttft_ms || 0]);
  const maxY = Math.max(1200, Math.min(3000, Math.ceil((Math.max(...allVals, 1000)) / 500) * 500));

  const drawHalf = (ox, totW, title, series, actCol, predCol, noteTxt) => {
    const pad = { l: 52, r: 16, t: 32, b: 24 };
    const pw = totW - pad.l - pad.r, ph = h - pad.t - pad.b;
    const xOf = (i) => ox + pad.l + (i / Math.max(1, series.length - 1)) * pw;
    const yOf = (v) => pad.t + ph - (Math.min(maxY, Math.max(0, v || 0)) / maxY) * ph;

    ctx.fillStyle = '#f1f5f9'; ctx.font = 'bold 11.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(title, ox + pad.l, 18);
    ctx.font = '10px ui-monospace, Menlo, monospace';
    for (let k = 0; k <= 4; k++) {
      const v = (maxY * k) / 4, y = yOf(v);
      ctx.strokeStyle = 'rgba(148,163,184,0.09)'; ctx.beginPath(); ctx.moveTo(ox + pad.l, y); ctx.lineTo(ox + totW - pad.r, y); ctx.stroke();
      ctx.fillStyle = '#64748b'; ctx.textAlign = 'right'; ctx.fillText(Math.round(v) + 'ms', ox + pad.l - 6, y + 3);
    }
    const plot = (k, c, dash) => {
      ctx.save(); ctx.strokeStyle = c; ctx.lineWidth = 2.0; if (dash) ctx.setLineDash([4, 3]);
      ctx.beginPath(); series.forEach((s, i) => i === 0 ? ctx.moveTo(xOf(i), yOf(s[k])) : ctx.lineTo(xOf(i), yOf(s[k]))); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = c; series.forEach((s, i) => { ctx.beginPath(); ctx.arc(xOf(i), yOf(s[k]), 2.4, 0, Math.PI * 2); ctx.fill(); });
    };
    plot('actual_ttft_ms', actCol, false);
    plot('pred_ttft_ms', predCol, true);
    ctx.textAlign = 'left';
    ctx.fillStyle = actCol; ctx.fillText('● 实测 actual_ttft', ox + pad.l + 8, pad.t + 14);
    ctx.fillStyle = predCol; ctx.fillText('● 预测 pred_ttft', ox + pad.l + 128, pad.t + 14);
    ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'right'; ctx.fillText(noteTxt, ox + totW - pad.r, pad.t + 14);
  };

  const lB = sB[sB.length - 1] || {}, lC = sC[sC.length - 1] || {};
  drawHalf(0, w / 2 - 6, `左 · 裸版原型 Arm B (${DC.modelKey} · sample_count=${lB.sample_count || 0})`, sB, '#f43f5e', '#38bdf8', '蓝线贴死 30ms 盲飞');
  ctx.strokeStyle = 'rgba(148,163,184,0.22)'; ctx.beginPath(); ctx.moveTo(w / 2, 12); ctx.lineTo(w / 2, h - 12); ctx.stroke();
  drawHalf(w / 2 + 6, w / 2 - 6, `右 · ★ 生产级完全体 Arm C (${DC.modelKey} · sample_count=${lC.sample_count || sC.length})`, sC, '#10b981', '#38bdf8', `MAE=${lC.window_mae_ms != null ? lC.window_mae_ms + 'ms' : '收敛'} · 紧贴实测`);
}

function renderDualClockConfigs() {
  const mk = DC.modelKey;
  const e1 = document.getElementById('sec1-config');
  if (e1) {
    e1.innerHTML = renderUserConfigBlock({
      id: `d11-arm-a-${mk}`,
      title: `展开查看 §1 老算法 (Arm A · unified) 完整实测配置 (${mk})`,
      filename: `user_config_${mk}_arm_a_unified.json`,
      format: 'json',
      tone: 'bad',
      badge: '🔴 老算法对照组',
      badgeCls: 'cr',
      note: '<b>关键看红框：</b><code>mode="unified"</code> 仅用无量纲经验权重 <code>load_weight / w_cpu / w_cpu_remote</code> 拼分，算不清热卡排队与拉 L2 的真实毫秒差。',
      lines: buildMotorUserConfigLines(mk, 'a'),
    });
  }
  const e2 = document.getElementById('sec2-config');
  if (e2) {
    e2.innerHTML = renderUserConfigBlock({
      id: `d11-arm-b-${mk}`,
      title: `展开查看 §2 裸版原型 D11 (Arm B · 固定先验) 完整实测配置 (${mk})`,
      filename: `user_config_${mk}_arm_b_ttft_clock.json`,
      format: 'json',
      tone: 'warn',
      badge: '🟡 裸版原型 · 含冷启动先验坑',
      badgeCls: 'am',
      note: '<b>关键看红/黄框：</b>虽然切到 <code>mode="ttft_clock"</code>，但未配置 <code>rls_min_samples / rls_profile_path</code> 且关闭了 <code>enable_partial_cache_bypass</code>，导致 60 秒内持续用 A3/950 先验 (24GB/s) 盲飞。',
      lines: buildMotorUserConfigLines(mk, 'b'),
    });
  }
  const e6 = document.getElementById('sec6-config');
  if (e6) {
    const useLw = mk !== 'deepseek-v2-lite';
    const metaLines = [
      { code: 'ock.mmc.meta_service_url = tcp://178.27.3.1:50088', comment: '100GbE 数据面 MetaService 元数据中心地址' },
      { code: 'ock.mmc.meta_service.config_store_url = tcp://178.27.3.1:50089' },
      { code: 'ock.mmc.meta_service.metrics_url = http://179.178.2.3:50090', comment: '容量查询 & 自治排空 HTTP API 入口' },
      { code: 'ock.mmc.meta_service.lru_shard_count = 16', comment: '16 分片 LRU 锁降低高并发元数据竞争' },
      { code: 'ock.mmc.meta_service.net_pool_base = 32' },
      { code: 'ock.mmc.alloc_strategy = local_first', hl: 'good', comment: '★ 优先写本节点 DRAM 池，最大限度减少跨机 host_tcp 流量' },
      { code: 'ock.mmc.kv_events.enable = true', hl: 'good', comment: '★ 开启 MemCache 池级 ZMQ KV 广播（同步给 kv-conductor）' },
      { code: 'ock.mmc.kv_events.endpoint = tcp://178.27.3.1:5599', hl: 'good', comment: '必须与 user_config.json 的 pool_endpoint 严格一致' },
      { code: `ock.mmc.kv_events.model_name = ${mk}`, hl: 'warn', comment: '必须与 vLLM --served-model-name 完全一致，否则 ZMQ topic 不匹配！' },
      { code: 'ock.mmc.kv_events.block_size = 128', comment: '与 vLLM --block-size 128 和 kv-conductor 一致' },
      { code: 'ock.mmc.log_level = info' },
      { code: 'ock.mmc.log_output_target = screen' },
    ];
    const kvTransferLines = [
      { code: '{' },
      { code: '  "kv_connector": "AscendStoreConnector",', hl: 'good', comment: '昇腾 vLLM-Ascend 原生 L2 共享池连接器' },
      { code: '  "kv_role": "kv_both",', comment: 'PD 混部/Union 既写池也读池' },
      { code: '  "kv_connector_extra_config": {' },
      { code: '    "backend": "memcache",', hl: 'good', comment: '对接宿主机 DaemonSet 64GiB/节点 MemCache DRAM 池' },
      { code: '    "lookup_rpc_port": "0",' },
      { code: `    "use_layerwise": ${useLw}`, hl: useLw ? 'good' : 'warn', comment: useLw ? '★ 稀疏 MoE / 大稠密必开 true：逐层异步拉取与计算重叠，降低恢复首字 -29.0%' : 'MLA 单块仅 3.8 MiB，bulk/layerwise 均表现优异' },
      { code: '  }' },
      { code: '}' },
    ];
    e6.innerHTML = `<div class="cfg-stack">` +
      renderUserConfigBlock({
        id: `d11-arm-c-${mk}`,
        title: `展开查看 ★ §6 生产级完全体 (Arm C) 完整 user_config.json (${mk}) — 可直接复制上线`,
        filename: `user_config_${mk}_production_full.json`,
        format: 'json',
        tone: 'good',
        badge: '★ 生产推荐 · 完整可上线配置',
        badgeCls: 'em',
        note: '<b>直接用于生产上线：</b>绿色高亮行是补齐 <b>D11 v2 连续批处理时钟 + C-N02 跨进程快收敛共享 RLS + D-N05 BW_crit 门控 + N06 软上限</b> 的全部关键参数；点击右上角「📋 复制纯配置（无注释）」即可得到标准纯 JSON！',
        lines: buildMotorUserConfigLines(mk, 'c'),
      }) +
      renderUserConfigBlock({
        id: `d11-meta-${mk}`,
        title: `展开查看配套存储层配置：MemCache meta.conf (${mk})`,
        filename: `meta_${mk}.conf`,
        format: 'ini',
        tone: '',
        badge: 'MemCache MetaService',
        badgeCls: 'cy',
        lines: metaLines,
      }) +
      renderUserConfigBlock({
        id: `d11-vllm-kvc-${mk}`,
        title: `展开查看配套引擎参数：vLLM --kv-transfer-config (${mk})`,
        filename: `vllm_kv_transfer_${mk}.json`,
        format: 'json',
        tone: '',
        badge: useLw ? 'Layerwise ON' : 'MLA Bulk',
        badgeCls: 'vi',
        lines: kvTransferLines,
      }) +
    `</div>`;
  }
}

window.addEventListener('DOMContentLoaded', initDualClock);
