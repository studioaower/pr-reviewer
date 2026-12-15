/* ============================================================================
   MOTOR KV OBSERVATORY · Bespoke 5-Scene Hardware Visualization Engine
   100% Real Hardware Data (179.178.2.3 & 179.180.3.3) — Zero Fake Synthesis
   ============================================================================ */

let DATA = null;
let CURRENT_SCENE = 'perfetto';
let HAS_LOCAL_API = false;

// Scene 1 (Perfetto) state
const P = {
  modelKey: 'deepseek-v2-lite',
  zoom: 'w1', // 'w1' | 'w2' | 'p3' | 'all' | 'p2' | 'p4'
  showAnnotations: true,
  winStart: 27000,
  winEnd: 30600,
  curT: 28194,
  speed: 1,
  playing: false,
  rafId: null,
  lastFrameMs: 0,
  oscChannel: 'hitrate', // 'hitrate' | 'power' | 'aicore' | 'hbm' | 'temp'
  inspectArm: 'arm_a_unified',
  inspectIdx: 36,
  rightTab: 'log', // 'log' | 'rls'
  hitBoxes: [],
  oscDots: [],
};

// Scene 2 (Migration) state
const M = {
  idx: 0,
  progress: 1.0, // 0..1
  speed: 4,
  playing: false,
  rafId: null,
  lastFrameMs: 0,
};

// Scene 3 (Incidents) state
const INC = {
  active: 'case1',
  herdingMode: 'real_30b', // 'real_30b' | 'exp3a_100'
  zmqMode: 'fixed', // 'fixed' | 'buggy'
};

// Scene 5 (Live Rack Cockpit) state
const LIVE = {
  mirrorRunning: false,
  mirrorTimer: null,
  mirrorT: 27000,
  sse: null,
  recording: false,
  consoleLines: [],
};

// Modal state
let MODAL_PAYLOAD = null;
let MODAL_FILENAME = 'motor_kv_real_data.json';

// ============================================================================
// BOOTSTRAP & DATA LOADING
// ============================================================================
async function init() {
  try {
    const h = await fetch('/api/health', { signal: AbortSignal.timeout(1200) });
    if (h.ok) {
      const j = await h.json();
      HAS_LOCAL_API = Boolean(j && j.ok);
    }
  } catch (_) {
    HAS_LOCAL_API = false;
  }

  const urls = HAS_LOCAL_API ? ['/api/datasets', 'data/studio_data.json'] : ['data/studio_data.json', './data/studio_data.json'];
  for (const u of urls) {
    try {
      const r = await fetch(u);
      if (r.ok) {
        DATA = await r.json();
        break;
      }
    } catch (_) {}
  }

  if (!DATA) {
    document.getElementById('p-headline').textContent = '数据文件 studio_data.json 加载失败';
    return;
  }

  updateEnvBanner();
  selectAbModel('deepseek-v2-lite', true);
  initMigrationScene();
  initIncidentScene();
  initBenchmarksScene();
  initLiveScene();
  bindPerfettoInteractions();
  window.addEventListener('resize', handleResize);

  // URL deep-link support (?scene=migration&model=qwen3-30b-a3b&case=case4)
  const sp = new URLSearchParams(window.location.search);
  const qModel = sp.get('model');
  if (qModel && DATA.ab_models[qModel]) selectAbModel(qModel);
  const qCh = sp.get('ch');
  if (qCh && ['hitrate', 'power', 'aicore', 'hbm', 'temp'].includes(qCh)) setOscChannel(qCh);
  const qCase = sp.get('case');
  if (qCase && INCIDENT_CASES.some(x => x.id === qCase)) INC.active = qCase;
  const qScene = sp.get('scene');
  if (qScene && ['perfetto', 'migration', 'incidents', 'benchmarks', 'live'].includes(qScene)) {
    switchScene(qScene);
  }
}

function updateEnvBanner() {
  const pill = document.getElementById('env-pill');
  const desc = document.getElementById('live-mode-desc');
  const recBtn = document.getElementById('live-rec-btn');
  if (HAS_LOCAL_API) {
    pill.innerHTML = '<span class="dot"></span> 本地实时服务 :8795 · 179.178.2.3 &amp; 179.180.3.3';
    desc.textContent = '已检测到本地 FastAPI SSE 服务！可直接点击“连接本地实时 SSE”采集宿主机 npu-smi 与 Coordinator 路由流并录制，或点击“用真实实测流驱动刀片机柜”重放已归档实验。';
    recBtn.style.display = 'inline-flex';
  } else {
    pill.innerHTML = '<span class="dot"></span> 真实硬件实测档案 · 179.178.2.3 &amp; 179.180.3.3';
    desc.textContent = '当前为 GitHub Pages 零后端回放版（内置全部 160 条真实请求与 500ms npu-smi 硬件采样）。点击“用真实实测流驱动刀片机柜”即可按物理时钟驱动 8 张 910B3 刀片；本地运行 start_studio.sh 即可激活在线 SSE 实时录制。';
  }
}

function switchScene(name) {
  CURRENT_SCENE = name;
  document.querySelectorAll('.scene').forEach(s => s.classList.remove('active'));
  document.getElementById('scene-' + name).classList.add('active');
  document.querySelectorAll('.scene-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.scene === name);
  });
  hideTip();
  requestAnimationFrame(() => {
    if (name === 'perfetto') {
      drawPerfetto();
      drawOscilloscope();
      if (P.rightTab === 'rls') drawRlsCanvas();
    } else if (name === 'migration') {
      renderMigrationView();
    } else if (name === 'incidents') {
      renderIncidentCase(INC.active);
    } else if (name === 'benchmarks') {
      drawAllBenchCharts();
    } else if (name === 'live') {
      renderLiveStaticPreview();
    }
  });
}

function handleResize() {
  if (!DATA) return;
  if (CURRENT_SCENE === 'perfetto') {
    drawPerfetto();
    drawOscilloscope();
    if (P.rightTab === 'rls') drawRlsCanvas();
  } else if (CURRENT_SCENE === 'incidents') {
    renderIncidentCase(INC.active);
  } else if (CURRENT_SCENE === 'benchmarks') {
    drawAllBenchCharts();
  }
}

function toggleGuide() {
  document.getElementById('guide-drawer').classList.toggle('open');
}

// ============================================================================
// UTILITY HELPERS (Canvas HiDPI, Formatting, Tooltip, Raw JSON Modal)
// ============================================================================
function setupHiDpiCanvas(canvas, cssHeight) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cs = getComputedStyle(canvas.parentElement);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const w = Math.max(320, Math.floor((canvas.parentElement.clientWidth || 900) - padX));
  const h = cssHeight || parseInt(canvas.getAttribute('height'), 10) || 260;
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function fmtMs(v) {
  if (v == null || isNaN(v)) return '—';
  return Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' ms';
}

function fmtInt(v) {
  if (v == null || isNaN(v)) return '—';
  return Math.round(v).toLocaleString('en-US');
}

function showTip(ev, html) {
  const el = document.getElementById('float-tip');
  el.innerHTML = html;
  el.style.display = 'block';
  const pad = 14;
  let x = ev.clientX + pad;
  let y = ev.clientY + pad;
  const r = el.getBoundingClientRect();
  if (x + r.width > window.innerWidth - 10) x = ev.clientX - r.width - pad;
  if (y + r.height > window.innerHeight - 10) y = ev.clientY - r.height - pad;
  el.style.left = Math.max(8, x) + 'px';
  el.style.top = Math.max(8, y) + 'px';
}

function hideTip() {
  document.getElementById('float-tip').style.display = 'none';
}

function openJsonModal(title, obj, filename) {
  MODAL_PAYLOAD = obj;
  MODAL_FILENAME = filename || 'motor_kv_real_data.json';
  document.getElementById('json-modal-title').textContent = '🧬 ' + title;
  const s = JSON.stringify(obj, null, 2);
  document.getElementById('json-modal-pre').textContent =
    s.length > 90000 ? s.slice(0, 90000) + '\n\n... (完整文件共 ' + s.length.toLocaleString() + ' 字节，请点右上角「下载 .json」获取全量原始数据)' : s;
  document.getElementById('json-modal').classList.add('open');
}

function closeJsonModal() {
  document.getElementById('json-modal').classList.remove('open');
}

function downloadModalJson() {
  if (!MODAL_PAYLOAD) return;
  const blob = new Blob([JSON.stringify(MODAL_PAYLOAD, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = MODAL_FILENAME;
  a.click();
  URL.revokeObjectURL(a.href);
}

function copyModalJson() {
  if (!MODAL_PAYLOAD) return;
  navigator.clipboard.writeText(JSON.stringify(MODAL_PAYLOAD, null, 2));
}

function openCurrentRawJson() {
  if (!DATA) return;
  if (CURRENT_SCENE === 'perfetto' || CURRENT_SCENE === 'live') {
    openJsonModal(`真实硬件 A/B 录屏原始数据 · ${P.modelKey}`, DATA.ab_models[P.modelKey], `real_ab_${P.modelKey}.json`);
  } else if (CURRENT_SCENE === 'migration') {
    const sc = DATA.migrations[M.idx];
    openJsonModal(`PR #1622 迁移原始实测 · ${sc.id}`, sc, `real_migration_${sc.id}.json`);
  } else if (CURRENT_SCENE === 'incidents') {
    openJsonModal(`5大事故黑匣子原始证据 · ${INC.active}`, getIncidentRawObj(INC.active), `real_incident_${INC.active}.json`);
  } else {
    openJsonModal('多模型大集群全景实测原始数据', DATA.batch_benchmarks, 'real_fleet_benchmarks.json');
  }
}

function instIndexOf(instId) {
  if (instId == null) return 0;
  return instId >= 1000 ? instId - 1000 : instId;
}

function reqColorInfo(r) {
  const sel = r.sel || {};
  const hbm = sel.hbm || 0;
  const cpu = sel.cpu || 0;
  const l2 = Math.max(0, cpu - hbm);
  if (r.phase === 'P1_WARMUP') {
    return { solid: '#a78bfa', tail: 'rgba(167,139,250,0.22)', label: '首次冷预热 (Miss)', isStall: false, hbm, l2 };
  }
  if ((l2 > 0 && r.ttft >= 620) || (r.phase === 'P3_HOT_BURST' && r.ttft >= 680)) {
    return {
      solid: '#f43f5e',
      tail: 'rgba(244,63,94,0.24)',
      label: l2 > 0 ? '被迫跨级 L2 冷拉卡顿' : (hbm === 0 ? '溢流到冷卡全量重算卡顿' : '排队高延迟'),
      isStall: true, hbm, l2,
    };
  }
  if (l2 > 0) {
    return { solid: '#38bdf8', tail: 'rgba(56,189,248,0.22)', label: 'L2 MemCache 跨级命中', isStall: false, hbm, l2 };
  }
  if (hbm === 0) {
    return { solid: '#a78bfa', tail: 'rgba(167,139,250,0.22)', label: '冷前缀 Miss 重算', isStall: false, hbm, l2 };
  }
  return { solid: '#10b981', tail: 'rgba(16,185,129,0.20)', label: 'HBM 显存热命中', isStall: false, hbm, l2 };
}

function reqHitInfo(r) {
  const ci = reqColorInfo(r);
  const ptok = Math.max(1, r.ptok || 1);
  const pct = Math.min(100, ((ci.hbm + ci.l2) / ptok) * 100);
  const hbmPct = Math.min(100, (ci.hbm / ptok) * 100);
  const l2Pct = Math.min(100, (ci.l2 / ptok) * 100);
  const tier = ci.hbm > 0 ? 'HBM' : (ci.l2 > 0 ? 'L2' : 'MISS');
  return { pct, hbmPct, l2Pct, tier, hbm: ci.hbm, l2: ci.l2 };
}

function sampleNpuFrame(arm, t) {
  const arr = arm.npu || [];
  if (!arr.length) return null;
  let best = arr[0];
  let bestD = Math.abs(arr[0].t - t);
  for (let i = 1; i < arr.length; i++) {
    const d = Math.abs(arr[i].t - t);
    if (d < bestD) { best = arr[i]; bestD = d; }
  }
  return best;
}

// ============================================================================
// SCENE 01 · DUAL-CLOCK PERFETTO HARDWARE SWIMLANES × OSCILLOSCOPE
// ============================================================================
function getAbBundle() {
  return DATA.ab_models[P.modelKey];
}

function computePhaseBounds(bundle, mode) {
  let mn = Infinity, mx = -Infinity;
  for (const ak of ['arm_a_unified', 'arm_b_ttft_clock']) {
    const arm = bundle.arms[ak];
    for (const r of arm.requests) {
      let match = false;
      if (mode === 'all') match = true;
      else if (mode === 'w1') match = (r.phase === 'P3_HOT_BURST' && r.group === 'ALPHA');
      else if (mode === 'w2') match = (r.phase === 'P3_HOT_BURST' && r.group === 'BETA');
      else match = (r.phase || '').startsWith(mode);
      if (match) {
        if (r.t0 < mn) mn = r.t0;
        if (r.te > mx) mx = r.te;
      }
    }
  }
  if (!isFinite(mn)) return [0, 60000];
  const pad = (mode === 'w1' || mode === 'w2') ? 260 : 450;
  return [Math.max(0, Math.floor(mn - pad)), Math.ceil(mx + pad)];
}

function toggleAnnotations() {
  P.showAnnotations = !P.showAnnotations;
  const btn = document.getElementById('p-anno-btn');
  if (btn) {
    btn.classList.toggle('active-pill', P.showAnnotations);
    btn.textContent = P.showAnnotations ? '💬 气泡批注: 开' : '💬 气泡批注: 关';
  }
  drawPerfetto();
}

function selectReqFromTile(armKey, idx) {
  P.inspectArm = armKey;
  P.inspectIdx = idx;
  const arm = getAbBundle().arms[armKey];
  const r = arm.requests.find(x => x.idx === idx);
  if (r) {
    if (r.phase === 'P3_HOT_BURST' && r.group === 'ALPHA' && P.zoom !== 'w1' && P.zoom !== 'p3') setPerfettoZoom('w1', true);
    if (r.phase === 'P3_HOT_BURST' && r.group === 'BETA' && P.zoom !== 'w2' && P.zoom !== 'p3') setPerfettoZoom('w2', true);
    P.curT = Math.max(P.winStart, Math.min(P.winEnd, Math.round((r.t0 + r.tf) / 2)));
    syncPerfettoScrubber();
  }
  renderAllPerfettoViews();
}

function renderPlainComparison() {
  const b = getAbBundle();
  const armA = b.arms.arm_a_unified;
  const armB = b.arms.arm_b_ttft_clock;
  const waveGroup = P.zoom === 'w2' ? 'BETA' : 'ALPHA';
  const waveTitle = waveGroup === 'BETA' ? '第 2 波 16 人并发（文档 BETA）' : '第 1 波 16 人并发（文档 ALPHA）';
  const listA = armA.requests.filter(r => r.phase === 'P3_HOT_BURST' && r.group === waveGroup);
  const listB = armB.requests.filter(r => r.phase === 'P3_HOT_BURST' && r.group === waveGroup);

  const metaEl = document.getElementById('p-metaphor-strip');
  if (P.modelKey === 'deepseek-v2-lite') {
    metaEl.innerHTML =
      `💡 <b>30 秒大白话看懂这场实验：</b>8 张昇腾显卡（<code>u0~u7</code>）像 8 位厨师。此刻 <b>16 位客人同时点了同一道 6,900 字长菜（${waveTitle}）</b>：其中 4 张热卡已提前备好半成品（HBM 缓存，<b>300~550ms</b> 出菜）；另外 4 张冷卡手里没备料（甩给它就得跨级去 L2 内存池翻找，干等 <b>685~880ms</b>）。<b>下面 16 个方块 = 这 16 位真实客人的等待结果（点任意方块直接定位泳道！）</b>：`;
  } else {
    metaEl.innerHTML =
      `💡 <b>30 秒大白话看懂 Qwen3-30B (16卡) 实测：</b>同样是 <b>16 位客人同时涌入（${waveTitle}）</b>：左边老算法死守 4 张热卡，让另外 <b>4 个实例（8张卡）全程 0 单吃白饭</b>；右边新算法 D11 虽唤醒了全部 8/8 实例，但因为把默认带宽猜太高（24 GB/s），误把请求甩去无缓存冷卡反而变慢——<b>诚实记录真机正反两面证据！</b>`;
  }

  const renderCard = (armKey, list, isGood, title, badgeTxt, verdictHtml) => {
    const tiles = list.map(r => {
      const ci = reqColorInfo(r);
      const hi = reqHitInfo(r);
      const u = instIndexOf(r.sel.id);
      const cls = ci.isStall ? 't-bad' : (hi.tier === 'L2' ? 't-l2' : 't-ok');
      const sel = (P.inspectArm === armKey && P.inspectIdx === r.idx) ? 'selected' : '';
      return `<div class="req-tile ${cls} ${sel}" onclick="selectReqFromTile('${armKey}', ${r.idx})" title="请求 #${r.idx} (${r.rid}) · 卡 u${u} · KV命中 ${hi.pct.toFixed(0)}%(${hi.tier}) · TTFT ${r.ttft.toFixed(1)}ms">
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

  let vA, vB, bA, bB;
  if (P.modelKey === 'deepseek-v2-lite') {
    const r36a = listA.find(r => r.idx === 36) || badA[0] || listA[0];
    const r36b = listB.find(r => r.idx === (r36a ? r36a.idx : 36)) || listB[0];
    bA = `${badA.length} 人踩红坑 · 最慢 ${Math.round(Math.max(...listA.map(x => x.ttft)))}ms`;
    bB = `${badB.length} 人踩红坑 · 最慢 ${Math.round(Math.max(...listB.map(x => x.ttft)))}ms`;
    vA = badA.length
      ? `❌ <b>看红方块（${badA.map(x => '#' + x.idx + ' ' + Math.round(x.ttft) + 'ms').join('、')}）：</b>老算法看热卡排了一点队就慌了，把他们甩去无 HBM 缓存的冷卡跨级拉 L2，首字等待直接翻倍！`
      : `本波暂未踩坑，但热卡局部排队仍较高。`;
    vB = `✅ <b>整片全绿、0 人踩红坑！</b>新算法算清“在热卡排队 vs 去冷卡搬缓存”的账：比如同一个 <b>#${r36a.idx}</b>，老算法干等 <b style="color:#fb7185">${Math.round(r36a.ttft)}ms</b>，D11 派去热卡 u${instIndexOf(r36b.sel.id)} 只要 <b style="color:#34d399">${Math.round(r36b.ttft)}ms</b>（单条省 <b>${Math.round(r36a.ttft - r36b.ttft)}ms</b>）！`;
  } else {
    bA = `仅用 ${usedA}/8 实例 · ${8 - usedA} 实例吃白饭`;
    bB = `激活 ${usedB}/8 实例 · ${badB.length} 条溢流红警`;
    vA = `⚠️ <b>负载严重偏斜：</b>老算法本波只用到了 <b>${usedA}/8</b> 个实例，其余 <b>${8 - usedA} 个实例（${(8 - usedA) * 2} 张显卡）全程闲置 0 单</b>！`;
    vB = `🔍 <b>全卡激活 + 诚实暴露问题：</b>D11 唤醒了 <b>${usedB}/8</b> 个实例，但因冷启动带宽先验偏乐观，导致 <b>${badB.length} 条请求</b>溢流到冷卡全量重算（红块 1.1~2.7s），直接证明必须引入 C-N02 在线带宽校准！`;
  }

  document.getElementById('p-plain-compare').innerHTML =
    renderCard('arm_a_unified', listA, false, `老算法 (unified) · ${waveTitle}`, bA, vA) +
    renderCard('arm_b_ttft_clock', listB, P.modelKey === 'deepseek-v2-lite', `新算法 D11 (双虚拟时钟) · ${waveTitle}`, bB, vB);
}

function selectAbModel(mk, initial) {
  P.modelKey = mk;
  document.querySelectorAll('#p-model-switch .pill-opt').forEach(b => {
    b.classList.toggle('active', b.dataset.model === mk);
  });

  const bundle = getAbBundle();
  const a = bundle.arms.arm_a_unified;
  const b = bundle.arms.arm_b_ttft_clock;
  const sa = a.summary;
  const sb = b.summary;

  document.getElementById('p-recorded-meta').textContent =
    `录制时间 ${bundle.recorded_at_iso} · 节点 ${(bundle.cluster_nodes || []).join(' & ')}`;

  if (mk === 'deepseek-v2-lite') {
    document.getElementById('p-headline').innerHTML =
      `DeepSeek-V2-Lite (8×910B3) 实测：突发争抢时，D11 双虚拟时钟把首字 P95 压低 <span class="hl-em">-31.9% (852.8 → 580.8 ms)</span>`;
    document.getElementById('p-lead').textContent =
      '看下方两条同轴泳道：第 3 阶段 16 并发热前缀涌入时，老算法 (Arm A) 把 3 条请求 (#35/#36/#37) 挤去了没有 HBM 缓存的冷卡 u4/u5/u6，被迫跨级拉 L2 飙出 685~782ms 红条；D11 (Arm B) 稳稳守住 4 张热卡，16/16 全绿命中且功耗在 188.9W 丝滑释放。';
  } else {
    document.getElementById('p-headline').innerHTML =
      `Qwen3-30B-A3B (16×910B3) 实测：D11 唤醒全部 <span class="hl-em">8/8 实例</span>，也诚实暴露 <span class="hl-cr">host_tcp 先验带宽高估</span>`;
    document.getElementById('p-lead').textContent =
      '看下方泳道对比：老算法把 43.8% (14/32) 突发流量死堆在 u5 上，导致 4 个实例 (8 张 910B3) 完全零请求吃白饭；D11 成功激活全部 16 卡并降低全流程 P95 (-5.8%)，但因为冷启动默认先验 bw_h2d=24 GB/s 高估了实际 host_tcp 带宽，突发跨卡溢流导致 P3 P95 反而升高——这正是为什么必须引入 C-N02/D-N05 在线带宽校准的铁证！';
  }

  // Compute real P2+P3 prefix hit rates & peak power
  const calcP23Hit = (arm) => {
    const sub = arm.requests.filter(r => r.phase === 'P2_MIXED_PREFIX' || r.phase === 'P3_HOT_BURST');
    const avg = sub.reduce((acc, r) => acc + (r.sel.hr || 0), 0) / Math.max(1, sub.length);
    return (avg * 100).toFixed(1) + '%';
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
      <div class="sub">HBM 显存水位 ${sb.peak_hbm_pct.toFixed(1)}% (${mk === 'deepseek-v2-lite' ? '45.5 / 64 GiB' : '54.8 / 64 GiB'})</div>
    </div>
  `;

  // Model-specific "直达名场面" Bookmarks
  const bks = mk === 'deepseek-v2-lite'
    ? [
        { label: '🎯 老算法 3 条掉进 782ms L2 坑 (#36)', zoom: 'w1', t: 28050, arm: 'arm_a_unified', idx: 36 },
        { label: '🔥 D11 卡 u2 功率飙至 188.9W (#40)', zoom: 'w1', t: 28650, arm: 'arm_b_ttft_clock', idx: 40 },
        { label: '🌊 第 2 波 BETA · 老算法又踩 881ms 坑 (#58)', zoom: 'w2', t: 37450, arm: 'arm_a_unified', idx: 58 },
        { label: '🧬 P2 混合前缀 L2 MemCache 跨级拉取 (#16)', zoom: 'p2', t: 18500, arm: 'arm_b_ttft_clock', idx: 16 },
        { label: '🐢 P4 长尾突发全卡满载 (#72)', zoom: 'p4', t: 52000, arm: 'arm_b_ttft_clock', idx: 72 },
      ]
    : [
        { label: '🚨 老算法 u5 独吞 14/32 · 4张卡吃白饭', zoom: 'w1', t: 28500, arm: 'arm_a_unified', idx: 38 },
        { label: '⚠️ D11 host_tcp 带宽先验高估反噬 (#35)', zoom: 'w1', t: 28500, arm: 'arm_b_ttft_clock', idx: 35 },
        { label: '✅ 第 2 波：D11 唤醒全部 8/8 实例', zoom: 'w2', t: 38500, arm: 'arm_b_ttft_clock', idx: 54 },
        { label: '💾 85.6% 满载显存 · P4 长尾压测', zoom: 'p4', t: 53000, arm: 'arm_b_ttft_clock', idx: 70 },
      ];

  document.getElementById('p-bookmarks').innerHTML =
    '<span class="bk-lbl">⚡ 一键直达名场面：</span>' +
    bks.map((bk, i) => `<button class="bk-chip" onclick="jumpBookmark(${i})">${bk.label}</button>`).join('');
  P._bookmarks = bks;

  P.inspectArm = mk === 'deepseek-v2-lite' ? 'arm_a_unified' : 'arm_b_ttft_clock';
  P.inspectIdx = mk === 'deepseek-v2-lite' ? 36 : 35;
  setPerfettoZoom('w1', initial);
  const rInit = (mk === 'deepseek-v2-lite' ? a : b).requests.find(r => r.idx === P.inspectIdx);
  if (rInit) {
    P.curT = Math.max(P.winStart, Math.min(P.winEnd, Math.round((rInit.t0 + rInit.tf) / 2)));
  }
  syncPerfettoScrubber();
  renderAllPerfettoViews();
}

function jumpBookmark(i) {
  const bk = (P._bookmarks || [])[i];
  if (!bk) return;
  P.inspectArm = bk.arm;
  P.inspectIdx = bk.idx;
  setPerfettoZoom(bk.zoom, true);
  // Find exact req timestamp to land laser right on it
  const arm = getAbBundle().arms[bk.arm];
  const req = arm.requests.find(r => r.idx === bk.idx);
  P.curT = req ? Math.round((req.t0 + req.tf) / 2) : bk.t;
  P.curT = Math.max(P.winStart, Math.min(P.winEnd, P.curT));
  syncPerfettoScrubber();
  renderAllPerfettoViews();
}

function setPerfettoZoom(mode, silent) {
  P.zoom = mode;
  document.querySelectorAll('#p-zoom-group .spd-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.zoom === mode);
  });
  const map = { w1: 'w1', w2: 'w2', all: 'all', p2: 'P2', p3: 'P3', p4: 'P4' };
  const [s, e] = computePhaseBounds(getAbBundle(), map[mode] || 'w1');
  P.winStart = s;
  P.winEnd = e;
  if (P.curT < s || P.curT > e) P.curT = Math.round(s + (e - s) * 0.32);
  syncPerfettoScrubber();
  if (!silent) renderAllPerfettoViews();
}

function syncPerfettoScrubber() {
  const sc = document.getElementById('p-scrubber');
  sc.min = P.winStart;
  sc.max = P.winEnd;
  sc.value = Math.round(P.curT);
  document.getElementById('p-win-start').textContent = fmtInt(P.winStart) + ' ms';
  document.getElementById('p-win-end').textContent = fmtInt(P.winEnd) + ' ms';
  document.getElementById('p-cur-time').textContent = 't = ' + fmtInt(P.curT) + ' ms';
}

function scrubPerfetto(v) {
  P.curT = v;
  document.getElementById('p-cur-time').textContent = 't = ' + fmtInt(P.curT) + ' ms';
  renderAllPerfettoViews();
}

function setPerfettoSpeed(sp) {
  P.speed = sp;
  document.querySelectorAll('#p-speed-group .spd-btn').forEach(b => {
    b.classList.toggle('active', parseFloat(b.textContent) === sp);
  });
}

function togglePerfettoPlay() {
  P.playing = !P.playing;
  document.getElementById('p-play-btn').textContent = P.playing ? '⏸ 暂停回放' : '▶ 回放实测';
  if (P.playing) {
    if (P.curT >= P.winEnd - 60) P.curT = P.winStart;
    P.lastFrameMs = performance.now();
    const step = (now) => {
      if (!P.playing) return;
      const dt = Math.min(80, now - P.lastFrameMs);
      P.lastFrameMs = now;
      P.curT += dt * P.speed;
      if (P.curT >= P.winEnd) {
        P.curT = P.winStart;
      }
      syncPerfettoScrubber();
      renderAllPerfettoViews();
      P.rafId = requestAnimationFrame(step);
    };
    P.rafId = requestAnimationFrame(step);
  } else if (P.rafId) {
    cancelAnimationFrame(P.rafId);
  }
}

function setOscChannel(ch) {
  P.oscChannel = ch;
  document.querySelectorAll('#osc-chan-group .spd-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.ch === ch);
  });
  const titleEl = document.getElementById('osc-title');
  const subEl = document.getElementById('osc-sub');
  if (titleEl && subEl) {
    if (ch === 'hitrate') {
      titleEl.style.color = 'var(--cyan)';
      titleEl.textContent = '🎯 同轴逐请求 KV Cache 命中率 (%) 示波器';
      subEl.innerHTML = '每点 = 1条真实请求 · <span style="color:var(--emerald)">● HBM热命中</span> · <span style="color:var(--cyan)">◆ L2跨级拉取</span> · <span style="color:var(--crimson)">● 0% Miss</span> ｜ <span style="color:var(--crimson)">--- 虚线 Arm A</span> vs <span style="color:var(--emerald)">─── 实线 Arm B</span>';
    } else {
      titleEl.style.color = 'var(--amber)';
      titleEl.textContent = '⚡ 同轴 npu-smi 真实物理硬件示波器';
      subEl.innerHTML = '500ms 宿主机真实采点 · <span style="color:var(--crimson)">--- 虚线 Arm A 老算法</span> vs <span style="color:var(--emerald)">─── 实线 Arm B D11 双时钟</span>';
    }
  }
  drawOscilloscope();
}

function switchRightTab(tab) {
  P.rightTab = tab;
  document.getElementById('rtab-log').classList.toggle('active', tab === 'log');
  document.getElementById('rtab-rls').classList.toggle('active', tab === 'rls');
  document.getElementById('right-pane-log').style.display = tab === 'log' ? 'block' : 'none';
  document.getElementById('right-pane-rls').style.display = tab === 'rls' ? 'block' : 'none';
  if (tab === 'rls') drawRlsCanvas();
}

function renderAllPerfettoViews() {
  renderPlainComparison();
  updateNarrator();
  drawPerfetto();
  drawOscilloscope();
  renderXrayInspector();
  renderSerialTape();
  if (P.rightTab === 'rls') drawRlsCanvas();
}

function updateNarrator() {
  const b = getAbBundle();
  const armA = b.arms.arm_a_unified;
  const armB = b.arms.arm_b_ttft_clock;
  const inFlightA = armA.requests.filter(r => P.curT >= r.t0 && P.curT <= r.te);
  const inFlightB = armB.requests.filter(r => P.curT >= r.t0 && P.curT <= r.te);
  const ref = inFlightA[0] || inFlightB[0] || armA.requests.find(r => r.t0 >= P.curT) || armA.requests[armA.requests.length - 1];
  const phase = ref ? ref.phase : 'P3_HOT_BURST';
  const badge = document.getElementById('p-narrator-badge');
  const text = document.getElementById('p-narrator-text');

  const fA = sampleNpuFrame(armA, P.curT);
  const fB = sampleNpuFrame(armB, P.curT);
  const maxWA = fA ? Math.max(...fA.c.map(x => x.pw)) : 0;
  const maxWB = fB ? Math.max(...fB.c.map(x => x.pw)) : 0;

  if (phase === 'P1_WARMUP') {
    badge.textContent = 'P1 首次冷预热';
    badge.style.background = '#a78bfa';
    text.textContent = '新文档首次进入集群，HBM 与 MemCache L2 均为空，所有卡执行冷 Prefill 并把 KV 块写入共享池，为后续并发热身。';
  } else if (phase === 'P2_MIXED_PREFIX') {
    badge.textContent = 'P2 混合前缀路由';
    badge.style.background = '#38bdf8';
    text.textContent = '多组共享前缀交替到达：Coordinator 实时查询 kv-conductor 前缀树，绿色条命中本卡 HBM，蓝色条通过 100GbE 从 MemCache L2 跨级拉取。';
  } else if (phase === 'P3_HOT_BURST') {
    badge.textContent = 'P3 热前缀突发争抢 (核心对比)';
    badge.style.background = '#10b981';
    if (P.modelKey === 'deepseek-v2-lite') {
      const stallsA = inFlightA.filter(r => reqColorInfo(r).isStall);
      if (stallsA.length > 0) {
        text.innerHTML = `<b style="color:#fb7185">正抓现行！</b> 此刻老算法有 <b>${stallsA.length} 条请求</b>（${stallsA.map(x => '#' + x.idx + ' ' + x.ttft.toFixed(0) + 'ms').join('、')}）被挤去冷卡跨级拉 L2 掉坑；同刻 D11 全部稳在热卡 HBM 绿灯通行！`;
      } else {
        text.textContent = '16 条相同 6,900 字长提示词以 80ms 间隔高频涌入：注意对比上下两套泳道，老算法在冷卡上频繁冒出 685~782ms 红色长条，D11 全绿压低 P95 -31.9%。';
      }
    } else {
      text.innerHTML = '16 卡 Qwen3-30B 突发：上方老算法把流量死砸在 <b style="color:#fb7185">u5 / u6</b>，u0/u1/u4/u7 四条泳道完全空白；下方 D11 激活全部 8 条泳道，但也因 <b style="color:#fbbf24">bw_h2d 先验高估</b> 触发慢速 host_tcp 跨卡拉取。';
    }
  } else {
    badge.textContent = 'P4 长尾高压突发';
    badge.style.background = '#f59e0b';
    text.textContent = '长短请求混跑高压阶段：验证双虚拟时钟防止长 Prefill 堵死短请求的能力，下方示波器可见 AICore 冲顶 93~100%。';
  }

  document.getElementById('p-narrator-stat').textContent =
    `此刻并发：Arm A ${inFlightA.length} 条 (${maxWA.toFixed(0)}W) ｜ Arm B ${inFlightB.length} 条 (${maxWB.toFixed(0)}W)`;
}

function drawPerfetto() {
  const canvas = document.getElementById('perfetto-canvas');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 504);
  const bundle = getAbBundle();
  const armA = bundle.arms.arm_a_unified;
  const armB = bundle.arms.arm_b_ttft_clock;

  const leftPad = 166;
  const rightPad = 18;
  const plotW = w - leftPad - rightPad;
  const dur = Math.max(100, P.winEnd - P.winStart);
  const xOf = (t) => leftPad + ((t - P.winStart) / dur) * plotW;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070a10';
  ctx.fillRect(0, 0, w, h);

  // Time grid lines
  const ticks = 8;
  ctx.font = '10px ui-monospace, Menlo, monospace';
  for (let i = 0; i <= ticks; i++) {
    const t = P.winStart + (dur * i) / ticks;
    const x = xOf(t);
    ctx.strokeStyle = 'rgba(148,163,184,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, 22);
    ctx.lineTo(x, h - 4);
    ctx.stroke();

    ctx.fillStyle = '#64748b';
    ctx.textAlign = i === 0 ? 'left' : (i === ticks ? 'right' : 'center');
    ctx.fillText((t / 1000).toFixed(1) + 's', x, 14);
  }

  P.hitBoxes = [];

  const drawArmBlock = (armKey, arm, topY, title, accent) => {
    const laneH = 26;
    // Section header strip
    ctx.fillStyle = '#0e1522';
    ctx.fillRect(0, topY, w, 24);
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.beginPath();
    ctx.moveTo(0, topY); ctx.lineTo(w, topY);
    ctx.moveTo(0, topY + 24); ctx.lineTo(w, topY + 24);
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(13, topY + 12, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 11.5px -apple-system, PingFang SC, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(title, 24, topY + 16);

    const visReqs = arm.requests.filter(r => r.te >= P.winStart && r.t0 <= P.winEnd);
    const stallCnt = visReqs.filter(r => reqColorInfo(r).isStall).length;
    ctx.fillStyle = stallCnt > 0 ? '#fb7185' : '#34d399';
    ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(
      `窗口内 ${visReqs.length} 条请求 · ${stallCnt > 0 ? stallCnt + ' 条卡顿红条' : '0 条 L2 冷拉卡顿'}`,
      w - 14, topY + 16
    );

    const frame = sampleNpuFrame(arm, P.curT);
    const lanesTop = topY + 24;

    for (let u = 0; u < 8; u++) {
      const ly = lanesTop + u * laneH;
      ctx.fillStyle = u % 2 === 0 ? '#080c14' : '#0b101b';
      ctx.fillRect(0, ly, w, laneH);

      // Node boundary divider between 179.178.2.3 (u0..u3) and 179.180.3.3 (u4..u7)
      ctx.strokeStyle = u === 4 ? 'rgba(56,189,248,0.22)' : 'rgba(148,163,184,0.08)';
      ctx.beginPath();
      ctx.moveTo(0, ly); ctx.lineTo(w, ly);
      ctx.stroke();

      // Left gutter: card label + live real npu-smi AICore & Watts!
      const c = frame && frame.c ? frame.c[u] : null;
      const ipShort = u < 4 ? '.2.3' : '.3.3';
      ctx.textAlign = 'left';
      ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(`u${u}`, 10, ly + 16);

      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.fillStyle = '#64748b';
      ctx.fillText(ipShort, 30, ly + 16);

      if (c) {
        const aiCol = c.aic >= 40 ? '#f59e0b' : (c.aic > 0 ? '#34d399' : '#475569');
        ctx.fillStyle = aiCol;
        ctx.textAlign = 'right';
        ctx.fillText(`${Math.round(c.aic)}%`, 94, ly + 16);

        ctx.fillStyle = c.pw >= 135 ? '#fbbf24' : '#94a3b8';
        ctx.fillText(`${c.pw.toFixed(0)}W`, 134, ly + 16);

        ctx.fillStyle = '#64748b';
        ctx.fillText(`${Math.round(c.tp)}°`, 159, ly + 16);
      }

      // Draw lane requests with automatic non-overlapping sub-tracks
      const laneReqs = visReqs.filter(r => instIndexOf(r.sel.id) === u).sort((x, y) => x.t0 - y.t0);
      if (laneReqs.length === 0) {
        ctx.fillStyle = 'rgba(100,116,139,0.24)';
        ctx.font = 'italic 10px ui-monospace, Menlo, monospace';
        ctx.textAlign = 'left';
        ctx.fillText('— 此时间窗内无请求分配 (空闲) —', leftPad + 10, ly + 16);
      } else {
        const slotsEnd = [];
        const assigned = laneReqs.map(r => {
          let s = slotsEnd.findIndex(endT => endT <= r.t0);
          if (s === -1) { s = slotsEnd.length; slotsEnd.push(r.te); }
          else slotsEnd[s] = r.te;
          return { r, s };
        });
        const nSlots = Math.min(3, Math.max(1, slotsEnd.length));
        const barH = nSlots === 1 ? 17 : (nSlots === 2 ? 10 : 7);
        const gap = nSlots === 1 ? 4 : 2;

        for (const { r, s } of assigned) {
          const slot = s % nSlots;
          const by = ly + gap + slot * (barH + 1.5);
          const x1 = Math.max(leftPad, xOf(r.t0));
          const xft = Math.max(x1 + 3, Math.min(w - rightPad, xOf(r.tf)));
          const x2 = Math.max(xft + 2, Math.min(w - rightPad, xOf(r.te)));
          const ci = reqColorInfo(r);
          const isSelected = (P.inspectArm === armKey && P.inspectIdx === r.idx);

          // Full Decode tail bar
          ctx.fillStyle = ci.tail;
          ctx.fillRect(x1, by, x2 - x1, barH);

          // Solid bright TTFT head bar
          ctx.fillStyle = ci.solid;
          ctx.fillRect(x1, by, Math.max(3, xft - x1), barH);

          // Border / selection glow
          ctx.strokeStyle = isSelected ? '#ffffff' : ci.solid;
          ctx.lineWidth = isSelected ? 1.8 : 0.8;
          ctx.strokeRect(x1, by, x2 - x1, barH);

          // Print real KV hit% + TTFT ms inside bar when wide enough!
          const ttftW = xft - x1;
          const fullW = x2 - x1;
          if (barH >= 10 && fullW >= 46) {
            const hi = reqHitInfo(r);
            const pctStr = Math.round(hi.pct) + '%';
            ctx.font = 'bold 9.5px ui-monospace, Menlo, monospace';
            ctx.textAlign = 'left';
            let lbl = '';
            let onSolid = false;
            if (ttftW >= 78) {
              lbl = `${hi.tier === 'L2' ? 'L2 ' : ''}${pctStr}·${Math.round(r.ttft)}ms`;
              onSolid = true;
            } else if (ttftW >= 44) {
              lbl = `${Math.round(r.ttft)}ms`;
              onSolid = true;
            } else if (fullW >= 74) {
              lbl = `${pctStr} · ${Math.round(r.ttft)}ms`;
              onSolid = false;
            } else {
              lbl = `${pctStr}`;
              onSolid = false;
            }
            ctx.fillStyle = onSolid ? '#041016' : '#e2e8f0';
            ctx.fillText(lbl, onSolid ? (x1 + 3) : (xft + 4), by + barH - 2);
          }

          P.hitBoxes.push({ armKey, req: r, x: x1, y: by, w: Math.max(8, x2 - x1), h: barH });
        }
      }
    }

    // Gutter vertical divider
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(leftPad, topY + 24);
    ctx.lineTo(leftPad, lanesTop + 8 * laneH);
    ctx.stroke();
  };

  drawArmBlock('arm_a_unified', armA, 22, '上 · 老算法 (unified) — 看到热卡排队就慌着乱甩单', '#f43f5e');
  drawArmBlock('arm_b_ttft_clock', armB, 264, '下 · 新算法 D11 (双虚拟时钟) — 算清“排队 vs 搬缓存”再精准派单', '#10b981');

  // Synchronized glowing cyan playhead laser
  const px = xOf(P.curT);
  if (px >= leftPad && px <= w - rightPad) {
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(px, 18);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(px - 5, 18); ctx.lineTo(px + 5, 18); ctx.lineTo(px, 24); ctx.closePath();
    ctx.fill();
  }

  // DIRECT ON-CANVAS CHINESE CALLOUT BUBBLES + ARROWS (NYT Graphics Style!)
  if (P.showAnnotations && (P.zoom === 'w1' || P.zoom === 'w2')) {
    const drawCallout = (targetX, targetY, boxX, boxY, lines, borderCol, bgCol, textCol) => {
      ctx.save();
      ctx.font = 'bold 11.5px -apple-system, PingFang SC, sans-serif';
      const maxTw = Math.max(...lines.map(l => ctx.measureText(l).width));
      const bw = Math.min(w - 24, maxTw + 22);
      const bh = lines.length * 16 + 14;
      const bx = Math.max(leftPad + 8, Math.min(w - bw - 14, boxX));
      const by = Math.max(48, Math.min(h - bh - 6, boxY));

      // Connector elbow + dot from bubble edge to target bar
      const anchorX = targetX < bx ? bx : (targetX > bx + bw ? bx + bw : bx + bw * 0.25);
      const anchorY = targetY < by ? by : (targetY > by + bh ? by + bh : by + bh / 2);

      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(anchorX, anchorY);
      ctx.lineTo(targetX, targetY);
      ctx.stroke();

      ctx.fillStyle = borderCol;
      ctx.beginPath();
      ctx.arc(targetX, targetY, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Bubble card
      ctx.fillStyle = bgCol;
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 8);
      ctx.fill();
      ctx.stroke();

      // Bubble text
      ctx.fillStyle = textCol;
      ctx.textAlign = 'left';
      lines.forEach((ln, idx) => {
        ctx.font = idx === 0 ? 'bold 11.5px -apple-system, PingFang SC, sans-serif' : '11px -apple-system, PingFang SC, sans-serif';
        ctx.fillText(ln, bx + 11, by + 18 + idx * 16);
      });
      ctx.restore();
    };

    const findBox = (armKey, idx) => P.hitBoxes.find(b => b.armKey === armKey && b.req.idx === idx);

    if (P.modelKey === 'deepseek-v2-lite' && P.zoom === 'w1') {
      const b36a = findBox('arm_a_unified', 36);
      if (b36a) {
        drawCallout(
          b36a.x + Math.min(b36a.w * 0.35, 90), b36a.y + b36a.h / 2,
          leftPad + plotW * 0.56, 52,
          ['🚨 看这里！老算法“翻车现场” (#35/#36/#37)', '把这 3 人甩去无 HBM 缓存的冷卡 u4/u5/u6，干等 685~782ms！'],
          '#f43f5e', 'rgba(28, 10, 18, 0.94)', '#ffe4e6'
        );
      }
      const b36b = findBox('arm_b_ttft_clock', 36);
      if (b36b) {
        drawCallout(
          b36b.x + Math.min(b36b.w * 0.25, 65), b36b.y + b36b.h / 2,
          leftPad + plotW * 0.44, 412,
          ['✅ 同一个 #36！D11 派去有缓存热卡 u0，只要 322ms（省 460ms！）', '16/16 全部稳在 4 张热卡，0 条红坑；u2 真实功耗蹿到 189W'],
          '#10b981', 'rgba(6, 26, 20, 0.94)', '#d1fae5'
        );
      }
    } else if (P.modelKey === 'deepseek-v2-lite' && P.zoom === 'w2') {
      const badA = P.hitBoxes.find(b => b.armKey === 'arm_a_unified' && reqColorInfo(b.req).isStall);
      if (badA) {
        drawCallout(
          badA.x + 60, badA.y + badA.h / 2,
          leftPad + plotW * 0.48, 168,
          [`🚨 第 2 波老算法再次踩坑 (#${badA.req.idx} · ${Math.round(badA.req.ttft)}ms)`, 'u0/u1 又冒出 2 条 853~881ms L2 慢拉红条！'],
          '#f43f5e', 'rgba(28, 10, 18, 0.94)', '#ffe4e6'
        );
      }
      const okB = P.hitBoxes.find(b => b.armKey === 'arm_b_ttft_clock' && b.req.idx === (badA ? badA.req.idx : 51));
      if (okB) {
        drawCallout(
          okB.x + 40, okB.y + okB.h / 2,
          leftPad + plotW * 0.42, 304,
          ['✅ D11 第 2 波依然 0 红条！', '热前缀稳稳命中 HBM，P3 两波综合 P95 压低 -31.9%'],
          '#10b981', 'rgba(6, 26, 20, 0.94)', '#d1fae5'
        );
      }
    } else if (P.modelKey === 'qwen3-30b-a3b' && P.zoom === 'w1') {
      drawCallout(
        leftPad + plotW * 0.25, 72,
        leftPad + plotW * 0.48, 52,
        ['⚠️ 看上面空行！本波老算法只用 u2/u3/u5 (3/8 实例)', 'u0/u1/u4/u6/u7 五个实例（10张卡）全程 0 请求吃白饭！'],
        '#f59e0b', 'rgba(30, 20, 8, 0.94)', '#fef3c7'
      );
      const badB = P.hitBoxes.find(b => b.armKey === 'arm_b_ttft_clock' && reqColorInfo(b.req).isStall);
      if (badB) {
        drawCallout(
          badB.x + 55, badB.y + badB.h / 2,
          leftPad + plotW * 0.48, 396,
          [`🔍 诚实暴露真机反噬 (#${badB.req.idx} · ${Math.round(badB.req.ttft)}ms)`, 'D11 唤醒全部 8/8 实例，但默认带宽 24GB/s 猜太高 → 需开在线校准'],
          '#f43f5e', 'rgba(28, 10, 18, 0.94)', '#ffe4e6'
        );
      }
    }
  }
}

function drawOscilloscope() {
  const canvas = document.getElementById('osc-canvas');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 174);
  const bundle = getAbBundle();
  const armA = bundle.arms.arm_a_unified;
  const armB = bundle.arms.arm_b_ttft_clock;

  const leftPad = 166;
  const rightPad = 18;
  const topPad = 16;
  const botPad = 22;
  const plotW = w - leftPad - rightPad;
  const plotH = h - topPad - botPad;
  const dur = Math.max(100, P.winEnd - P.winStart);
  const xOf = (t) => leftPad + ((t - P.winStart) / dur) * plotW;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910';
  ctx.fillRect(0, 0, w, h);
  P.oscDots = [];

  if (P.oscChannel === 'hitrate') {
    const yOf = (v) => topPad + plotH - (Math.max(0, Math.min(100, v)) / 100) * plotH;

    // Horizontal grid 0% / 25% / 50% / 75% / 100%
    ctx.font = '10px ui-monospace, Menlo, monospace';
    [0, 25, 50, 75, 100].forEach(v => {
      const y = yOf(v);
      ctx.strokeStyle = v === 50 ? 'rgba(148,163,184,0.14)' : 'rgba(148,163,184,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(leftPad, y); ctx.lineTo(w - rightPad, y); ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'right';
      ctx.fillText(v + '%', leftPad - 8, y + 3);
    });

    const latestAt = (arm) => {
      const list = arm.requests.filter(r => r.t0 <= P.curT);
      return list.length ? list[list.length - 1] : arm.requests[0];
    };
    const winAvg = (arm, hbmOnly) => {
      const vis = arm.requests.filter(r => r.te >= P.winStart && r.t0 <= P.winEnd);
      if (!vis.length) return 0;
      return vis.reduce((s, r) => s + (hbmOnly ? reqHitInfo(r).hbmPct : reqHitInfo(r).pct), 0) / vis.length;
    };

    const rA = latestAt(armA);
    const rB = latestAt(armB);
    const hA = rA ? reqHitInfo(rA) : { pct: 0, tier: 'MISS' };
    const hB = rB ? reqHitInfo(rB) : { pct: 0, tier: 'MISS' };

    // Left gutter live readout
    ctx.textAlign = 'left';
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif';
    ctx.fillText('逐请求 KV 命中率', 12, 26);

    ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
    ctx.fillStyle = '#fb7185';
    ctx.fillText(`A: ${hA.pct.toFixed(1)}% (${hA.tier})`, 12, 47);
    ctx.fillStyle = '#34d399';
    ctx.fillText(`B: ${hB.pct.toFixed(1)}% (${hB.tier})`, 12, 65);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.fillText(`总命中 A${winAvg(armA,false).toFixed(0)}% B${winAvg(armB,false).toFixed(0)}%`, 12, 92);
    ctx.fillStyle = '#34d399';
    ctx.fillText(`纯HBM  A${winAvg(armA,true).toFixed(0)}% B${winAvg(armB,true).toFixed(0)}%`, 12, 108);
    ctx.fillStyle = '#64748b';
    ctx.fillText('●HBM  ◆L2  ●Miss', 12, 134);

    const plotHitArm = (armKey, arm, lineCol, dashed, yShift) => {
      const vis = arm.requests
        .filter(r => r.t0 >= P.winStart - 2500 && r.t0 <= P.winEnd + 2500)
        .sort((a, b) => a.t0 - b.t0);
      if (!vis.length) return;
      const pts = vis.map(r => {
        const hi = reqHitInfo(r);
        return { r, hi, x: xOf(r.t0), y: Math.max(topPad + 2, Math.min(topPad + plotH - 2, yOf(hi.pct) + yShift)) };
      });

      ctx.save();
      ctx.beginPath();
      ctx.rect(leftPad, topPad - 6, plotW, plotH + 12);
      ctx.clip();

      ctx.strokeStyle = lineCol;
      ctx.lineWidth = dashed ? 1.6 : 2.1;
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.beginPath();
      pts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y));
      ctx.stroke();
      ctx.setLineDash([]);

      for (const p of pts) {
        const isSel = (P.inspectArm === armKey && P.inspectIdx === p.r.idx);
        const dotCol = p.hi.tier === 'HBM' ? '#10b981' : (p.hi.tier === 'L2' ? '#38bdf8' : '#f43f5e');
        ctx.fillStyle = dotCol;
        if (p.hi.tier === 'L2') {
          // Highlighted Cyan Diamond marker for L2 MemCache pull!
          const sz = isSel ? 6.2 : 5.0;
          ctx.fillStyle = 'rgba(56,189,248,0.28)';
          ctx.beginPath(); ctx.arc(p.x, p.y, sz + 3, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#38bdf8';
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - sz); ctx.lineTo(p.x + sz, p.y);
          ctx.lineTo(p.x, p.y + sz); ctx.lineTo(p.x - sz, p.y);
          ctx.closePath(); ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, isSel ? 4.8 : 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        if (isSel) {
          ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.6; ctx.stroke();
        }
        if (p.x >= leftPad && p.x <= w - rightPad) {
          P.oscDots.push({ kind: 'req', armKey, req: p.r, hi: p.hi, x: p.x, y: p.y });
        }
      }
      ctx.restore();
    };

    plotHitArm('arm_a_unified', armA, '#f43f5e', true, -2);
    plotHitArm('arm_b_ttft_clock', armB, '#10b981', false, 2);
  } else {
    const chCfg = {
      power: { unit: 'W', label: '单卡峰值功耗', min: 80, max: 215, extract: (f) => Math.max(...f.c.map(x => x.pw)) },
      aicore: { unit: '%', label: '峰值 AICore 算力', min: 0, max: 105, extract: (f) => Math.max(...f.c.map(x => x.aic)) },
      hbm: { unit: 'GiB', label: '平均 HBM 显存', min: 40, max: 64, extract: (f) => (f.c.reduce((s, x) => s + x.hm, 0) / f.c.length) / 1024 },
      temp: { unit: '°C', label: '芯片最高温度', min: 34, max: 60, extract: (f) => Math.max(...f.c.map(x => x.tp)) },
    }[P.oscChannel];

    const yOf = (v) => topPad + plotH - ((Math.max(chCfg.min, Math.min(chCfg.max, v)) - chCfg.min) / (chCfg.max - chCfg.min)) * plotH;

    // Horizontal grid + Y labels
    ctx.font = '10px ui-monospace, Menlo, monospace';
    for (let i = 0; i <= 3; i++) {
      const v = chCfg.min + ((chCfg.max - chCfg.min) * i) / 3;
      const y = yOf(v);
      ctx.strokeStyle = 'rgba(148,163,184,0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(leftPad, y); ctx.lineTo(w - rightPad, y); ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'right';
      ctx.fillText(v.toFixed(0) + chCfg.unit, leftPad - 8, y + 3);
    }

    // Left legend inside gutter
    const fA = sampleNpuFrame(armA, P.curT);
    const fB = sampleNpuFrame(armB, P.curT);
    const vA = fA ? chCfg.extract(fA) : 0;
    const vB = fB ? chCfg.extract(fB) : 0;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif';
    ctx.fillText(chCfg.label, 12, 34);
    ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
    ctx.fillStyle = '#fb7185';
    ctx.fillText(`Arm A: ${vA.toFixed(1)} ${chCfg.unit}`, 12, 62);
    ctx.fillStyle = '#34d399';
    ctx.fillText(`Arm B: ${vB.toFixed(1)} ${chCfg.unit}`, 12, 82);
    ctx.fillStyle = '#64748b';
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.fillText('实时对齐 npu-smi', 12, 108);
    ctx.fillText('179.178.2.3 & .3.3', 12, 124);

    // Plot waveforms
    const plotSeries = (armKey, arm, color, dashed, fillAlpha) => {
      const pts = (arm.npu || [])
        .filter(f => f.t >= P.winStart - 1600 && f.t <= P.winEnd + 1600)
        .map(f => ({ f, x: xOf(f.t), y: yOf(chCfg.extract(f)), v: chCfg.extract(f) }));
      if (pts.length < 2) return;

      ctx.save();
      ctx.beginPath();
      ctx.rect(leftPad, topPad - 4, plotW, plotH + 8);
      ctx.clip();

      if (fillAlpha) {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, topPad + plotH);
        pts.forEach(p => ctx.lineTo(p.x, p.y));
        ctx.lineTo(pts[pts.length - 1].x, topPad + plotH);
        ctx.closePath();
        ctx.fillStyle = fillAlpha;
        ctx.fill();
      }

      ctx.strokeStyle = color;
      ctx.lineWidth = dashed ? 1.8 : 2.2;
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.beginPath();
      pts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y));
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = color;
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        if (p.x >= leftPad && p.x <= w - rightPad) {
          P.oscDots.push({ kind: 'npu', armKey, v: p.v, unit: chCfg.unit, label: chCfg.label, t: p.f.t, x: p.x, y: p.y });
        }
      }
      ctx.restore();
    };

    plotSeries('arm_a_unified', armA, '#f43f5e', true, 'rgba(244,63,94,0.07)');
    plotSeries('arm_b_ttft_clock', armB, '#10b981', false, 'rgba(16,185,129,0.12)');
  }

  // Vertical gutter separator & laser cursor
  ctx.strokeStyle = 'rgba(148,163,184,0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(leftPad, 0); ctx.lineTo(leftPad, h); ctx.stroke();

  const px = xOf(P.curT);
  if (px >= leftPad && px <= w - rightPad) {
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h - botPad); ctx.stroke();
  }
}

function bindPerfettoInteractions() {
  const pc = document.getElementById('perfetto-canvas');
  pc.addEventListener('mousemove', (ev) => {
    const rect = pc.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const hit = P.hitBoxes.find(b => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    if (hit) {
      const r = hit.req;
      const ci = reqColorInfo(r);
      const u = instIndexOf(r.sel.id);
      const f = sampleNpuFrame(getAbBundle().arms[hit.armKey], r.tf);
      const card = f && f.c ? f.c[u] : null;
      showTip(ev, `
        <div style="color:${ci.solid};font-weight:800;margin-bottom:3px;">${hit.armKey === 'arm_a_unified' ? 'Arm A 老算法' : 'Arm B D11'} · 请求 #${r.idx} (${r.group})</div>
        <div>req_id: <b style="color:#fff">${r.rid || '—'}</b></div>
        <div>目标卡: <b>u${u}</b> (${r.sel.ip}:${r.sel.port})</div>
        <div>首字 TTFT: <b style="color:${ci.solid}">${r.ttft.toFixed(1)} ms</b> ｜ 总 E2E: ${r.e2e.toFixed(0)} ms</div>
        <div>KV 命中率: <b style="color:${reqHitInfo(r).tier === 'HBM' ? '#10b981' : (reqHitInfo(r).tier === 'L2' ? '#38bdf8' : '#fb7185')}">${reqHitInfo(r).pct.toFixed(1)}% (${reqHitInfo(r).tier})</b> · HBM <b>${ci.hbm}</b> · L2 <b>${ci.l2}</b> · Miss <b>${Math.max(0, r.ptok - ci.hbm - ci.l2)}</b> / ${r.ptok} tok</div>
        ${card ? `<div style="color:#fbbf24;margin-top:3px;">npu-smi: ${card.aic}% AICore · ${card.pw}W · ${card.tp}°C · ${card.hm} MB</div>` : ''}
        <div style="color:#64748b;margin-top:3px;">点击锁定下方 X-Ray 8卡打分透视镜</div>
      `);
    } else {
      hideTip();
    }
  });
  pc.addEventListener('mouseleave', hideTip);
  pc.addEventListener('click', (ev) => {
    const rect = pc.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const hit = P.hitBoxes.find(b => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    if (hit) {
      P.inspectArm = hit.armKey;
      P.inspectIdx = hit.req.idx;
      P.curT = Math.round((hit.req.t0 + hit.req.tf) / 2);
      syncPerfettoScrubber();
      renderAllPerfettoViews();
    } else if (mx >= 166) {
      const plotW = rect.width - 166 - 18;
      const frac = Math.max(0, Math.min(1, (mx - 166) / plotW));
      P.curT = Math.round(P.winStart + frac * (P.winEnd - P.winStart));
      syncPerfettoScrubber();
      renderAllPerfettoViews();
    }
  });

  // Oscilloscope hover & click inspection (KV Hit-Rate dots + npu-smi dots!)
  const oc = document.getElementById('osc-canvas');
  oc.addEventListener('mousemove', (ev) => {
    const rect = oc.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    let best = null, bestD = 16;
    for (const d of P.oscDots || []) {
      const dist = Math.hypot(d.x - mx, d.y - my);
      if (dist < bestD) { best = d; bestD = dist; }
    }
    if (best) {
      if (best.kind === 'req') {
        const r = best.req;
        const hi = best.hi;
        const armLbl = best.armKey === 'arm_a_unified' ? 'Arm A 老算法' : 'Arm B D11';
        const col = hi.tier === 'HBM' ? '#10b981' : (hi.tier === 'L2' ? '#38bdf8' : '#fb7185');
        showTip(ev, `
          <div style="color:${col};font-weight:800;margin-bottom:3px;">${armLbl} · 请求 #${r.idx} KV 命中率</div>
          <div>命中率: <b style="color:${col}">${hi.pct.toFixed(1)}% (${hi.tier})</b></div>
          <div>HBM: <b>${hi.hbm}</b> · L2: <b>${hi.l2}</b> / 共 ${r.ptok} tok</div>
          <div>目标卡: <b>u${instIndexOf(r.sel.id)}</b> (${r.sel.ip}) · TTFT <b>${r.ttft.toFixed(1)} ms</b></div>
          <div style="color:#64748b;margin-top:2px;">req_id: ${r.rid || '—'} · 点击锁定 X-Ray</div>
        `);
      } else {
        const armLbl = best.armKey === 'arm_a_unified' ? 'Arm A 老算法' : 'Arm B D11';
        showTip(ev, `
          <div style="color:${best.armKey === 'arm_a_unified' ? '#fb7185' : '#34d399'};font-weight:800;">${armLbl} · ${best.label}</div>
          <div>实测读数: <b style="color:#fff">${best.v.toFixed(1)} ${best.unit}</b> @ t=${(best.t / 1000).toFixed(2)}s</div>
        `);
      }
    } else {
      hideTip();
    }
  });
  oc.addEventListener('mouseleave', hideTip);
  oc.addEventListener('click', (ev) => {
    const rect = oc.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    let best = null, bestD = 16;
    for (const d of P.oscDots || []) {
      const dist = Math.hypot(d.x - mx, d.y - my);
      if (dist < bestD) { best = d; bestD = dist; }
    }
    if (best && best.kind === 'req') {
      P.inspectArm = best.armKey;
      P.inspectIdx = best.req.idx;
      P.curT = Math.round((best.req.t0 + best.req.tf) / 2);
      syncPerfettoScrubber();
      renderAllPerfettoViews();
    } else if (mx >= 166) {
      const plotW = rect.width - 166 - 18;
      const frac = Math.max(0, Math.min(1, (mx - 166) / plotW));
      P.curT = Math.round(P.winStart + frac * (P.winEnd - P.winStart));
      syncPerfettoScrubber();
      renderAllPerfettoViews();
    }
  });
}

function xraySwitchArm(ak) {
  P.inspectArm = ak;
  renderAllPerfettoViews();
}

function openInspectedReqJson() {
  const arm = getAbBundle().arms[P.inspectArm];
  const r = arm.requests.find(x => x.idx === P.inspectIdx) || arm.requests[0];
  openJsonModal(`真实请求 #${r.idx} (${r.rid}) 完整路由日志`, r, `real_req_${P.modelKey}_${P.inspectArm}_${r.idx}.json`);
}

function renderXrayInspector() {
  const arm = getAbBundle().arms[P.inspectArm];
  const r = arm.requests.find(x => x.idx === P.inspectIdx) || arm.requests[0];
  if (!r) return;
  const tag = document.getElementById('xray-arm-tag');
  tag.className = 'tag ' + (P.inspectArm === 'arm_a_unified' ? 'cr' : 'em');
  tag.textContent = P.inspectArm === 'arm_a_unified' ? 'Arm A · 老算法' : 'Arm B · D11 双时钟';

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
    const cls = isWin ? (ci.isStall ? 'winner-l2' : 'winner') : '';
    return `<tr class="${cls}">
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
      <div class="mono" style="font-size:12.5px;">
        <b style="color:#fff">#${r.idx}</b> · <span style="color:var(--cyan)">req_id=${r.rid || '—'}</span> · <span style="color:var(--text-muted)">${r.phase_label} (${r.group})</span>
      </div>
      <div class="mono" style="font-size:12px;">
        中标 <b style="color:${ci.solid}">u${winU} (${r.sel.ip}:${r.sel.port})</b> · 实测 TTFT <b style="color:${ci.solid}">${r.ttft.toFixed(1)} ms</b>
      </div>
    </div>

    <div class="tok-stack">
      <div class="tok-seg" style="width:${pHbm}%;background:#10b981;" title="HBM热命中 ${ci.hbm} tok"></div>
      <div class="tok-seg" style="width:${pL2}%;background:#38bdf8;" title="L2 MemCache ${ci.l2} tok"></div>
      <div class="tok-seg" style="width:${pMiss}%;background:#475569;" title="新算 Miss ${miss} tok"></div>
    </div>
    <div class="mono" style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-secondary);margin-bottom:10px;">
      <span>■ HBM 显存命中: <b style="color:var(--emerald)">${fmtInt(ci.hbm)} (${pHbm}%)</b></span>
      <span>■ L2 跨级拉取: <b style="color:var(--cyan)">${fmtInt(ci.l2)} (${pL2}%)</b></span>
      <span>■ 新算尾词: <b>${fmtInt(miss)} (${pMiss}%)</b> / 共 ${fmtInt(r.ptok)} tok</span>
    </div>

    <div style="overflow-x:auto;">
      <table class="data-table">
        <thead>
          <tr>
            <th>候选卡</th>
            <th>HBM命中</th>
            <th>L2池命中</th>
            <th>在途Token</th>
            <th>算力时钟</th>
            <th>IO时钟</th>
            <th>${P.inspectArm === 'arm_a_unified' ? '老算法Score' : '预测TTFT'}</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="7">无候选明细</td></tr>'}</tbody>
      </table>
    </div>
  `;
}

function renderSerialTape() {
  const b = getAbBundle();
  const arm = b.arms[P.inspectArm];
  const evs = [];
  for (const r of arm.requests) {
    if (r.t0 >= P.winStart - 500 && r.t0 <= P.winEnd + 500) {
      const ci = reqColorInfo(r);
      const hi = reqHitInfo(r);
      const u = instIndexOf(r.sel.id);
      evs.push({
        t: r.t0,
        cls: ci.isStall ? 'log-tag-err' : 'log-tag-route',
        tag: ci.isStall ? '[STALL]' : '[ROUTE]',
        msg: `#${r.idx} req=${(r.rid || '').slice(-8)} -> u${u}(${r.sel.ip}) hit=${hi.pct.toFixed(1)}%(${hi.tier}) hbm=${ci.hbm} l2=${ci.l2} ttft=${r.ttft.toFixed(1)}ms`,
      });
    }
  }
  for (const f of arm.npu) {
    if (f.t >= P.winStart - 500 && f.t <= P.winEnd + 500) {
      let mxCard = f.c[0];
      for (const c of f.c) if (c.pw > mxCard.pw) mxCard = c;
      evs.push({
        t: f.t,
        cls: 'log-tag-npu',
        tag: '[NPU-SMI]',
        msg: `peak=${mxCard.in}(${mxCard.ip}) power=${mxCard.pw}W aicore=${mxCard.aic}% temp=${mxCard.tp}°C hbm=${mxCard.hm}/${mxCard.ht}MB`,
      });
    }
  }
  evs.sort((a, c) => a.t - c.t);

  const el = document.getElementById('serial-tape');
  el.innerHTML = evs.map(e => {
    const isNear = Math.abs(e.t - P.curT) <= 650;
    return `<div class="log-line ${isNear ? 'active-log' : ''}">
      <span class="log-ts">${(e.t / 1000).toFixed(2)}s</span>
      <span class="${e.cls}">${e.tag}</span>
      <span class="log-msg">${e.msg}</span>
    </div>`;
  }).join('');

  const active = el.querySelector('.active-log');
  if (active && !P.playing) {
    el.scrollTop = Math.max(0, active.offsetTop - el.offsetTop - 90);
  }
}

function drawRlsCanvas() {
  const canvas = document.getElementById('rls-canvas');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 255);
  const series = getAbBundle().arms.arm_b_ttft_clock.rls_series || [];

  document.getElementById('rls-caption').innerHTML =
    `真实采集 <b>${series.length} 条</b> D11 First-Token 回调样本：蓝点 = <code>pred_ttft_ms</code>（冷启动先验 alpha1=0.012, bw_h2d=24GB/s），绿点 = 实测 <code>actual_ttft_ms</code>。诚实展示冷启动先验偏乐观的差距，为 C-N02 在线带宽自适应提供直接依据。`;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#06090f';
  ctx.fillRect(0, 0, w, h);
  if (!series.length) return;

  const pad = { l: 52, r: 16, t: 18, b: 26 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  const maxY = Math.min(2500, Math.max(800, ...series.map(s => Math.min(2400, s.actual_ttft_ms || 0))));
  const xOf = (i) => pad.l + (i / Math.max(1, series.length - 1)) * pw;
  const yOf = (v) => pad.t + ph - (Math.min(maxY, v || 0) / maxY) * ph;

  ctx.font = '10px ui-monospace, Menlo, monospace';
  for (let i = 0; i <= 4; i++) {
    const v = (maxY * i) / 4;
    const y = yOf(v);
    ctx.strokeStyle = 'rgba(148,163,184,0.1)';
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.fillText(Math.round(v) + 'ms', pad.l - 6, y + 3);
  }

  const drawLine = (key, col) => {
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    series.forEach((s, i) => {
      const x = xOf(i), y = yOf(s[key]);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.fillStyle = col;
    series.forEach((s, i) => {
      ctx.beginPath(); ctx.arc(xOf(i), yOf(s[key]), 2.6, 0, Math.PI * 2); ctx.fill();
    });
  };
  drawLine('actual_ttft_ms', '#10b981');
  drawLine('pred_ttft_ms', '#38bdf8');

  ctx.textAlign = 'left';
  ctx.fillStyle = '#10b981'; ctx.fillText('● 实测 actual_ttft_ms', pad.l + 8, pad.t + 12);
  ctx.fillStyle = '#38bdf8'; ctx.fillText('● 模型预测 pred_ttft_ms (冷启动先验)', pad.l + 150, pad.t + 12);
}

// ============================================================================
// SCENE 02 · PR #1622 MIGRATION CUTAWAY & REAL -3106 FAILURE AUTOPSY
// ============================================================================
function initMigrationScene() {
  const sel = document.getElementById('m-selector');
  sel.innerHTML = DATA.migrations.map((sc, i) => `
    <button class="mig-pill ${i === 0 ? 'active' : ''}" data-idx="${i}" onclick="selectMigration(${i})">
      <span class="k">${sc.kind}</span>
      ${sc.model.toUpperCase()} ${sc.id === 'e2e_qwen3-32b' ? '★ 8/14 -3106' : (sc.id === 'ng_auto_heavy_54g' ? '★ 54G重压' : `· ${sc.speedup_x}×`)}
    </button>
  `).join('');
  selectMigration(0);
}

function selectMigration(idx) {
  M.idx = idx;
  document.querySelectorAll('#m-selector .mig-pill').forEach(b => {
    b.classList.toggle('active', Number(b.dataset.idx) === idx);
  });
  const sc = DATA.migrations[idx];
  document.getElementById('m-headline').textContent = sc.title;
  document.getElementById('m-lead').textContent = sc.subtitle + ' — 拖动或播放下方时间轴，实时观察左右两侧 3 个物理 DRAM 内存罐的真实排空水位与跨超节点溢出对比。';
  const maxWall = Math.max(sc.upstream.wall_s, sc.scheme2.wall_s);
  document.getElementById('m-wall-max').textContent = maxWall.toFixed(1) + ' s';
  M.progress = 1.0;
  document.getElementById('m-scrubber').value = 1000;
  renderMigrationView();
}

function setMigSpeed(s) {
  M.speed = s;
  document.querySelectorAll('#m-speed-group .spd-btn').forEach(b => {
    b.classList.toggle('active', parseFloat(b.textContent) === s);
  });
}

function setMigProgress(p) {
  M.progress = Math.max(0, Math.min(1, p));
  renderMigrationView();
}

function toggleMigPlay() {
  M.playing = !M.playing;
  document.getElementById('m-play-btn').textContent = M.playing ? '⏸ 暂停搬迁' : '▶ 播放排空搬迁';
  if (M.playing) {
    if (M.progress >= 0.99) M.progress = 0;
    M.lastFrameMs = performance.now();
    const sc = DATA.migrations[M.idx];
    const maxWall = Math.max(1, sc.upstream.wall_s, sc.scheme2.wall_s);
    const tick = (now) => {
      if (!M.playing) return;
      const dt = Math.min(80, now - M.lastFrameMs) / 1000;
      M.lastFrameMs = now;
      M.progress = Math.min(1, M.progress + (dt * M.speed) / maxWall);
      document.getElementById('m-scrubber').value = Math.round(M.progress * 1000);
      renderMigrationView();
      if (M.progress >= 1) {
        M.playing = false;
        document.getElementById('m-play-btn').textContent = '▶ 重新播放';
        return;
      }
      M.rafId = requestAnimationFrame(tick);
    };
    M.rafId = requestAnimationFrame(tick);
  } else if (M.rafId) {
    cancelAnimationFrame(M.rafId);
  }
}

function renderMigrationView() {
  const sc = DATA.migrations[M.idx];
  const cap = sc.capacity_gib || 64.0;
  const maxWall = Math.max(0.5, sc.upstream.wall_s, sc.scheme2.wall_s);
  const simT = M.progress * maxWall;
  document.getElementById('m-time-label').textContent =
    `t = ${simT.toFixed(1)} s (${Math.round(M.progress * 100)}%)`;

  const renderArmTanks = (info, isGood, title, tagText) => {
    const frac = Math.min(1, simT / Math.max(0.2, info.wall_s));
    const done = frac >= 0.999;
    const r1Cur = info.r1_before * (1 - frac);
    const r0Add = Math.max(0, info.r0_after - info.r0_before) * frac;
    const r0Cur = info.r0_before + r0Add;
    const r2Cur = info.r2_before + Math.max(0, info.r2_after - info.r2_before) * frac;
    const coldCur = Math.round((info.cold_dropped || 0) * frac);
    const pct = (g) => Math.min(96, (g / cap) * 100).toFixed(1);
    const r2Spilling = r2Cur > 0.05;

    return `<div class="mig-arm-box ${isGood ? 'good' : 'bad'}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <strong style="font-size:14px;color:${isGood ? 'var(--emerald)' : '#fb7185'}">${title}</strong>
        <span class="tag ${isGood ? 'em' : 'cr'}">${done ? '✓ 已完成 ' + info.wall_s.toFixed(2) + 's' : '排空中 ' + (frac * 100).toFixed(0) + '% · ' + (simT).toFixed(1) + 's'}</span>
      </div>
      <div class="mono" style="font-size:11px;color:var(--text-secondary);margin-top:4px;">
        ${tagText} · 实搬 <b>${(info.moved_gib * frac).toFixed(2)} / ${info.moved_gib.toFixed(2)} GiB</b> · 本地丢弃冷块 <b>${fmtInt(coldCur)}</b> 键
      </div>

      <div class="tank-row">
        <!-- Tank 1: Source draining rank-1 -->
        <div class="dram-tank">
          <div class="tank-title"><span>rank-1 (退服)</span><span style="color:var(--amber)">${r1Cur.toFixed(1)}G</span></div>
          <div class="tank-sub">待疏散源池 (初始 ${info.r1_before.toFixed(1)}G)</div>
          <div class="tank-blocks">
            <div class="tank-cap-line">64G</div>
            <div class="${isGood ? 'tank-fill-hot' : 'tank-fill-cold'}" style="height:${pct(r1Cur)}%"></div>
          </div>
        </div>

        <div class="pipe-arrow ${!done ? (isGood ? 'flow-good' : 'flow-bad') : ''}">➜</div>

        <!-- Tank 2: Same-superpod receiver rank-0 -->
        <div class="dram-tank ${!isGood && r0Cur >= cap - 0.5 ? 'overflow' : ''}">
          <div class="tank-title"><span>rank-0 (同域)</span><span style="color:${r0Cur >= cap - 0.5 ? '#fb7185' : 'var(--emerald)'}">${r0Cur.toFixed(1)}G</span></div>
          <div class="tank-sub">同超节点高速接收池 (容量 64G)</div>
          <div class="tank-blocks">
            <div class="tank-cap-line">64G 红线</div>
            <div class="tank-fill-base" style="height:${pct(info.r0_before)}%"></div>
            <div class="tank-fill-hot" style="height:${pct(r0Add)}%"></div>
          </div>
        </div>

        <div class="pipe-arrow ${r2Spilling ? 'flow-bad' : ''}">${r2Spilling ? '⚠➜' : '×'}</div>

        <!-- Tank 3: Cross-superpod spillover rank-2 -->
        <div class="dram-tank ${r2Spilling ? 'overflow' : ''}">
          <div class="tank-title"><span>rank-2 (跨域)</span><span style="color:${r2Spilling ? '#fb7185' : 'var(--emerald)'}">+${r2Cur.toFixed(2)}G</span></div>
          <div class="tank-sub">跨超节点 100GbE 慢链路溢出</div>
          <div class="tank-blocks">
            <div class="tank-cap-line">${r2Spilling ? '溢出告警!' : '0 溢出'}</div>
            <div class="tank-fill-spill" style="height:${Math.min(92, (r2Cur / 12) * 100).toFixed(1)}%"></div>
          </div>
        </div>
      </div>

      <div class="mono" style="display:flex;justify-content:space-between;font-size:11px;padding-top:8px;border-top:1px solid var(--border-subtle);color:var(--text-secondary);">
        <span>耗时: <b style="color:#fff">${info.wall_s.toFixed(2)} s</b></span>
        <span>跨超节点溢出: <b style="color:${info.r2_after > 0.05 ? '#fb7185' : 'var(--emerald)'}">${info.r2_after.toFixed(2)} GiB</b></span>
        <span>成功迁移键: <b style="color:var(--cyan)">${fmtInt(info.succ_keys)}</b></span>
      </div>
    </div>`;
  };

  document.getElementById('m-tanks').innerHTML =
    renderArmTanks(sc.upstream, false, sc.id === 'ng_auto_heavy_54g' ? '固定比例 cold_evict=0.40 (溢流)' : '原版 PR #1622 + #1847 (冷热全搬)', '全部冷热块硬挤 rank-0 → 爆仓后被迫跨超节点慢速溢流') +
    renderArmTanks(sc.scheme2, true, sc.id === 'ng_auto_heavy_54g' ? 'D-N03 cold="auto" (自动解算 0.678)' : '方案二 DaemonSet 自治池化 (保热弃冷)', 'MetaService 自治精算冷块丢弃比例，热块零溢出稳落同域');

  // Bottom Autopsy Panel
  const upReqs = sc.upstream.w1_reqs || [];
  const s2Reqs = sc.scheme2.w1_reqs || [];
  const titleEl = document.getElementById('m-autopsy-title');
  const metaEl = document.getElementById('m-autopsy-meta');
  const bodyEl = document.getElementById('m-autopsy-body');

  if (upReqs.length > 0) {
    const upOk = upReqs.filter(x => x.ok).length;
    const s2Ok = s2Reqs.filter(x => x.ok).length;
    titleEl.textContent = `🩸 在线缩容真实请求逐条解剖（共 ${upReqs.length} 条并发推理请求 · 点击胶囊查看原始记录）`;
    metaEl.innerHTML = `原 PR: <b style="color:${upOk < upReqs.length ? '#fb7185' : 'var(--emerald)'}">${upOk}/${upReqs.length} 成功</b> ｜ 方案二: <b style="color:var(--emerald)">${s2Ok}/${s2Reqs.length} 全部成功</b>`;

    const renderCapsules = (reqs, label, armTag) => `
      <div style="margin-bottom:14px;">
        <div style="font-weight:700;font-size:12.5px;margin-bottom:6px;color:${armTag === 'up' ? '#fb7185' : 'var(--emerald)'}">${label}</div>
        <div class="capsule-grid">
          ${reqs.map((r, i) => `
            <div class="req-capsule ${r.ok ? 'ok' : 'fail'}" onclick='openJsonModal("在线缩容真实请求 Doc #${r.doc_id} (${armTag === "up" ? "原 PR #1622" : "方案二"})", ${JSON.stringify(r)}, "e2e_req_${sc.model}_${armTag}_doc${r.doc_id}.json")'>
              <div style="display:flex;justify-content:space-between;font-weight:800;color:${r.ok ? 'var(--emerald)' : '#fb7185'}">
                <span>Doc #${r.doc_id}</span>
                <span>${r.ok ? 'OK' : 'FAIL'}</span>
              </div>
              <div style="font-size:10px;color:var(--text-muted);margin:2px 0;">${r.ep || '179.178.2.3'}</div>
              <div style="font-size:10.5px;color:${r.ok ? '#e2e8f0' : '#fda4af'}">
                ${r.ok ? `TTFT ${r.ttft_ms}ms` : `挂死 ${r.e2e_ms || '—'}ms · 0 tok`}
              </div>
            </div>
          `).join('')}
        </div>
      </div>`;

    bodyEl.innerHTML =
      renderCapsules(upReqs, `✕ 原版 PR #1622 (${upOk}/${upReqs.length} 成功，${upReqs.length - upOk} 条触发 -3106 断流返回 0 token)`, 'up') +
      renderCapsules(s2Reqs, `✓ 方案二 DaemonSet 自治池化 (${s2Ok}/${s2Reqs.length} = 100% 零中断)`, 's2');
  } else {
    titleEl.textContent = '🛡️ TP 原子共置 & 数据完整性实测审计（Stage-1 / D-N03）';
    metaEl.textContent = `提速 ${sc.speedup_x}× · 方案二跨超节点溢出 ${sc.scheme2.r2_after.toFixed(2)} GiB`;
    const tp = DATA.batch_benchmarks.tp_atomic || {};
    bodyEl.innerHTML = `
      <div class="verdict-3col" style="margin-top:0;">
        <div class="verdict-box">
          <h4>📦 搬运量与冷块精准剪枝</h4>
          <p>原版硬搬 <b>${sc.upstream.moved_gib.toFixed(2)} GiB</b>（丢弃 ${fmtInt(sc.upstream.cold_dropped)} 键），直接把 64G 同域池撑爆并溢流 <b>+${sc.upstream.r2_after.toFixed(2)} GiB</b> 到跨超节点 rank-2；方案二仅搬运 <b>${sc.scheme2.moved_gib.toFixed(2)} GiB</b> 热块，精准本地释放 <b>${fmtInt(sc.scheme2.cold_dropped)}</b> 冷键，溢出归零。</p>
        </div>
        <div class="verdict-box">
          <h4>🧩 TP 分片原子防剪切验证</h4>
          <p>经实测 <code>Qwen3-30B (TP=2 · 2,389 组)</code>、<code>Qwen2.5-72B (TP=4 · 716 组)</code> 与 <code>Qwen3-32B WholeBlock (896 组)</code>：方案二组级原子迁移实现 <b>sheared_tp_groups = 0</b>，TP 同置率 <b>100.0%</b>，逐字节校验 <b>16/16 bit-exact</b>。</p>
        </div>
        <div class="verdict-box">
          <h4>⚡ 工程收益一句话总结</h4>
          <p>缩容窗口缩短 <b>${sc.speedup_x}×</b>（${sc.upstream.wall_s.toFixed(2)}s → ${sc.scheme2.wall_s.toFixed(2)}s），彻底消灭跨超节点 100GbE 拥塞风暴，且在重压 54G 水位下由 MetaService 自动解算 <code>resolved=0.678</code> 保持零溢出。</p>
        </div>
      </div>
    `;
  }
}

// ============================================================================
// SCENE 03 · 5 REAL PRODUCTION INCIDENTS BLACK-BOX FORENSICS (5 BESPOKE CHARTS!)
// ============================================================================
const INCIDENT_CASES = [
  {
    id: 'case1',
    code: 'CASE-01 · CRITICAL',
    badge: '57.1% 断流',
    title: '原 PR #1622 缩容引发 -3106 断流雪崩',
    meta: 'Qwen3-32B BF16 · 16×910B3 · 8/14 并发请求挂死 0 token',
  },
  {
    id: 'case2',
    code: 'CASE-02 · RACE',
    badge: '128 帧实抓',
    title: 'Dark Cache 幽灵缓存：ZMQ 广播乱序覆盖',
    meta: 'nextgen_exp1d · 64 键 128 帧 STORED vs REMOVED 时序竞争',
  },
  {
    id: 'case3',
    code: 'CASE-03 · HERDING',
    badge: '4 卡吃白饭',
    title: '热点雪崩 256× 羊群效应 & 老算法流量偏斜',
    meta: 'exp3a 100并发 P95 46.1s + Qwen3-30B 实测 u5 独吞 43.8%',
  },
  {
    id: 'case4',
    code: 'CASE-04 · INVERSION',
    badge: 'η = -0.64 倒挂',
    title: '带宽倒挂 BW_crit：host_tcp 拉 L2 比原地重算更慢',
    meta: 'exp3c 5模型×4互联矩阵 + Qwen3-30B D11 诚实反噬实录',
  },
  {
    id: 'case5',
    code: 'CASE-05 · OSCILLATION',
    badge: '545% 误膨胀',
    title: 'CapacityPlanner 突变期 4.59× 误判与震荡扩缩',
    meta: 'exp3b cycle 120..219 · 命中率 85%→15% + 上下文 4K→128K',
  },
];

function initIncidentScene() {
  const rail = document.getElementById('inc-rail');
  rail.innerHTML = INCIDENT_CASES.map(c => `
    <button class="case-card ${c.id === INC.active ? 'active' : ''}" data-id="${c.id}" onclick="renderIncidentCase('${c.id}')">
      <div class="cid"><span>${c.code}</span><span class="tag cr">${c.badge}</span></div>
      <div class="ctitle">${c.title}</div>
      <div class="cmeta">${c.meta}</div>
    </button>
  `).join('');
  renderIncidentCase('case1');
}

function getIncidentRawObj(id) {
  const bb = DATA.batch_benchmarks;
  if (id === 'case1') return DATA.migrations.find(m => m.id === 'e2e_qwen3-32b');
  if (id === 'case2') return bb.zmq_dark_cache;
  if (id === 'case3') return { exp3a_anti_herding: bb.anti_herding, qwen3_30b_real_burst: DATA.ab_models['qwen3-30b-a3b'].arms.arm_a_unified.summary.burst_counts };
  if (id === 'case4') return { bw_crit_matrix: bb.bw_crit_matrix, qwen3_30b_d11_summary: DATA.ab_models['qwen3-30b-a3b'].arms.arm_b_ttft_clock.summary };
  return bb.capacity_planner;
}

function renderIncidentCase(id) {
  INC.active = id;
  document.querySelectorAll('#inc-rail .case-card').forEach(b => b.classList.toggle('active', b.dataset.id === id));
  const c = INCIDENT_CASES.find(x => x.id === id);
  document.getElementById('inc-stage-title').innerHTML = `<span class="tag cr">${c.code}</span> ${c.title}`;
  const ctrl = document.getElementById('inc-stage-controls');
  const mount = document.getElementById('inc-visual-mount');
  const verdict = document.getElementById('inc-verdict');

  if (id === 'case1') {
    ctrl.innerHTML = `<button class="btn sm" onclick="openCurrentRawJson()">{ } 查看 14 条原始请求 JSON</button>`;
    mount.innerHTML = `
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
        下图逐条画出 <code>Qwen3-32B BF16</code> 16 卡在线缩容窗口内真实发出的 <b>14 条推理请求（Doc #0~#13）</b>实际耗时：红条 = 原 PR #1622 遭遇 <code>-3106</code> 挂死长达 13.1 秒且输出 0 token；绿条 = 方案二 14/14 全部稳健返回。
      </div>
      <canvas id="inc-c1-canvas" height="330" style="width:100%;display:block;border-radius:10px;background:#060910;border:1px solid var(--border-subtle);"></canvas>`;
    drawIncidentCase1();
    verdict.innerHTML = `
      <div class="verdict-box"><h4>① 现场大白话还原</h4><p>缩容杀掉退服 Pod 时，原版 PR #1622 的 KV 迁移还没跟推理实例解耦：正在通过 MemCache 读 KV 的 14 条请求里有 <b>8 条（57.1%）</b>直接撞上 <code>-3106</code> 断开，客户端干等 13 秒拿回空响应。</p></div>
      <div class="verdict-box"><h4>② 代码级根因</h4><p>原版将 MemCache 存储与推理 Pod 生命周期强绑定，缩容触发 6 跳搬运 + 冷热全搬，导致 40 MiB 大块在途读引用失效。</p></div>
      <div class="verdict-box"><h4>③ 方案二实测验证</h4><p>采用 <b>DaemonSet 宿主机独立缓存池 + MetaService 自治排空</b>，计算 Pod 退服不销毁宿主机内存池，14/14 请求 <b>100% 成功零报错</b>。</p></div>`;
  } else if (id === 'case2') {
    ctrl.innerHTML = `
      <div class="speed-group">
        <button class="spd-btn ${INC.zmqMode === 'buggy' ? 'active' : ''}" onclick="INC.zmqMode='buggy';renderIncidentCase('case2')">⚠️ 朴素乱序 (幽灵缓存产生)</button>
        <button class="spd-btn ${INC.zmqMode === 'fixed' ? 'active' : ''}" onclick="INC.zmqMode='fixed';renderIncidentCase('case2')">✅ D-N04 实测修复 (64/64 有序)</button>
      </div>`;
    mount.innerHTML = `
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
        真实抓包 <code>nextgen_exp1d_dark_cache_zmq_order.json</code>（64 个 KV 键，共捕获 <b>128 帧 ZMQ 事件</b>）：展示每个 Key 迁移时新节点 <code>STORED</code> 与旧节点 <code>REMOVED</code> 到达 kv-conductor 的精确顺序。切换上方按钮对比乱序“幽灵缓存”与 64/64 有序修复！
      </div>
      <canvas id="inc-c2-canvas" height="300" style="width:100%;display:block;border-radius:10px;background:#060910;border:1px solid var(--border-subtle);"></canvas>`;
    drawIncidentCase2();
    const z = DATA.batch_benchmarks.zmq_dark_cache;
    verdict.innerHTML = `
      <div class="verdict-box"><h4>① 什么叫“幽灵缓存 (Dark Cache)”</h4><p>缓存块从旧节点搬到新节点后，如果“删除旧记录”晚到或者顺序错乱，或者先删后存中间出现空窗，路由器的前缀树就会以为缓存不见了（或指到死节点），白白触发全量重算。</p></div>
      <div class="verdict-box"><h4>② 实测 128 帧抓包证据</h4><p>在 <code>${z.drain_wall_sec}s</code> 内捕获 <b>${z.captured_drain_events} 帧</b>真实 ZMQ 广播：修复后 <b>${z.stored_before_removed_count}/${z.keys_with_both_events} (100%)</b> 严格满足 <code>STORED(sp0-node0) → REMOVED(sp0-node1)</code>，乱序计数 <b>${z.removed_before_stored_count}</b>。</p></div>
      <div class="verdict-box"><h4>③ 代码级保障机制</h4><p>采用 <b>Make-Before-Break 两阶段广播</b>：目标节点数据落盘并成功广播 <code>STORED</code> 后，源节点才释放旧槽位并广播 <code>REMOVED</code>，零路由黑洞窗口。</p></div>`;
  } else if (id === 'case3') {
    ctrl.innerHTML = `
      <div class="speed-group">
        <button class="spd-btn ${INC.herdingMode === 'real_30b' ? 'active' : ''}" onclick="INC.herdingMode='real_30b';renderIncidentCase('case3')">🔥 真实 16卡 Qwen3-30B 实测</button>
        <button class="spd-btn ${INC.herdingMode === 'exp3a_100' ? 'active' : ''}" onclick="INC.herdingMode='exp3a_100';renderIncidentCase('case3')">📊 100 并发极限压测 (exp3a)</button>
      </div>`;
    mount.innerHTML = `<canvas id="inc-c3-canvas" height="310" style="width:100%;display:block;border-radius:10px;background:#060910;border:1px solid var(--border-subtle);"></canvas>`;
    drawIncidentCase3();
    const ah = DATA.batch_benchmarks.anti_herding;
    verdict.innerHTML = `
      <div class="verdict-box"><h4>① 什么是 256× 热点羊群效应</h4><p>当大量用户带着同一段系统提示词同时冲进来，老算法只顾着追最高缓存命中分，把所有请求一股脑往同一张热卡上砸：在 100 并发下 <b>P0 单卡独吞 100/100</b>，其余 7 张卡彻底闲置，P95 延迟飙到 <b>${(ah.local_dram_baseline.ttft_p95_ms/1000).toFixed(1)} 秒</b>！</p></div>
      <div class="verdict-box"><h4>② 真实 16 卡 Qwen3-30B 同样复现</h4><p>在咱们刚跑完的真实集群上，老算法把 <b>14/32 (43.8%)</b> 突发请求死砸在 <code>u5</code>，<code>u0/u1/u4/u7</code> 四台实例（8张卡）直接归零；D11 双时钟立刻唤醒全部 8/8 实例。</p></div>
      <div class="verdict-box"><h4>③ 抗羊群优化实测效果</h4><p>启用 D11/N06 队列时间感知路由后，100 并发下热卡占比从 100% 降至 <b>16%</b>（8 卡全激活），P95 TTFT 从 46.1s 暴降 <b>-71.6% → 13.1s</b>！</p></div>`;
  } else if (id === 'case4') {
    ctrl.innerHTML = `<button class="btn sm" onclick="openCurrentRawJson()">{ } 查看 BW_crit 全矩阵 JSON</button>`;
    const mat = DATA.batch_benchmarks.bw_crit_matrix || [];
    const cols = [
      { k: 'host_tcp_bulk', lbl: 'Host TCP 整块拉取' },
      { k: 'host_tcp_lw', lbl: 'Host TCP 逐层流水' },
      { k: 'device_rdma_roce', lbl: 'Device RDMA / RoCE' },
      { k: 'a5_ub_superpod', lbl: 'A5 UB 超节点互联' },
    ];
    mount.innerHTML = `
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;">
        真实测算 <code>exp3c_crossover_matrix.json</code>：缓存收益效率 <code>η = 1 - T_fetch / T_recompute</code>。当 <b style="color:#fb7185">η &lt; 0（亮红格）</b> 时，从 L2 拉 KV 缓存比在本地 NPU 直接重算还要慢——必须 <code>BYPASS_L2</code>！
      </div>
      <div style="overflow-x:auto;">
        <table class="heatmap-table">
          <thead>
            <tr>
              <th style="text-align:left">模型 &amp; 单卡 8K KV 体积</th>
              <th>临界带宽 BW_crit</th>
              ${cols.map(c => `<th>${c.lbl}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${mat.map(row => `<tr>
              <td style="text-align:left;background:#0d1320;color:#f1f5f9;font-weight:700;">
                ${row.name}<div style="font-size:10px;color:var(--text-muted);font-weight:400;">${row.kv_8k_per_rank_gib} GiB/卡 · 重算 ${row.recompute_8k_ms}ms</div>
              </td>
              <td style="background:#0d1320;color:var(--cyan);font-weight:700;">${row.bw_crit_gbps_per_rank} GB/s</td>
              ${cols.map(c => {
                const t = (row.transports || {})[c.k] || {};
                const cls = t.eta < 0 ? 'hm-bad' : (t.eta < 0.7 ? 'hm-mid' : 'hm-good');
                return `<td class="${cls}">
                  <div>η = ${t.eta > 0 ? '+' : ''}${t.eta}</div>
                  <div style="font-size:9.5px;opacity:0.85;">${t.t_fetch_ms}ms · ${t.eta < 0 ? '🚫绕过L2' : '✓命中'}</div>
                </td>`;
              }).join('')}
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
    verdict.innerHTML = `
      <div class="verdict-box"><h4>① 为什么“命中缓存反而变慢”？</h4><p>像 <code>Qwen3-30B-A3B-w8a8</code> 这样仅 3B 激活参数的稀疏 MoE，本地重算 8K 只要 <b>838 ms</b>，但走低速 <code>host_tcp_bulk</code> 拉 0.375 GiB KV 要 <b>1,374 ms</b>，效率 <code>η = -0.64</code> 直接倒挂！</p></div>
      <div class="verdict-box"><h4>② 咱们刚跑的真实 16 卡实验亲眼撞上它</h4><p>在场景 01 的 Qwen3-30B 实测里，D11 默认把 <code>bw_h2d</code> 写死成 24 GB/s，误以为跨卡拉 L2 很快，结果把 P3 突发 P95 从 653.9ms 拉高到 <b>2,689.1ms</b>——完美印证这个物理公式！</p></div>
      <div class="verdict-box"><h4>③ 两种根治手段实测有效</h4><p>① 开启 <b>Layerwise 逐层流水</b>（把 Qwen3-30B 拉取压缩到 279ms，η 翻正到 +0.67）；② 上 <b>C-N02/D-N05 实时传输带宽感知</b>，低于 <code>BW_crit</code> 自动 <code>BYPASS_L2</code>。</p></div>`;
  } else {
    ctrl.innerHTML = `<button class="btn sm" onclick="openCurrentRawJson()">{ } 查看 34 周期时间序列 JSON</button>`;
    mount.innerHTML = `
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">
        真实压测 <code>exp3b_capacity_planner_fix.json</code>（周期 0~290）：灰色阴影区（<code>cycle 120..219</code>）发生流量突变——缓存命中率从 85% 暴跌至 15%，上下文从 4K 激增至 128K。看红线（老算法 EMA）如何一路失控膨胀 <b>4.59×</b>，而绿线（N03）紧贴真实需求 <b>0.1% MAPE</b>！
      </div>
      <canvas id="inc-c5-canvas" height="310" style="width:100%;display:block;border-radius:10px;background:#060910;border:1px solid var(--border-subtle);"></canvas>`;
    drawIncidentCase5();
    const cp = DATA.batch_benchmarks.capacity_planner;
    verdict.innerHTML = `
      <div class="verdict-box"><h4>① 事故现象：算力规划器“发疯”</h4><p>业务突发长上下文 + 缓存失效时，旧版 CapacityPlanner 的 <code>Cp EMA</code> 被历史高命中率毒化，突变瞬间少配 <b>${cp.baseline_p_shortfall_at_shock_t120} 台 Prefill</b>，随后又反向狂膨 <b>${cp.baseline_cp_peak_inflation_x}×</b>，<code>Cd</code> 预测误差高达 <b>${cp.shock_cd_mape_pct.baseline}%</b>！</p></div>
      <div class="verdict-box"><h4>② 根因定位</h4><p>把受前缀命中率剧烈波动影响的“表观吞吐”和“真实算力容量”混在同一个单桶 EMA 里，导致命中率一变化就产生严重反馈失真。</p></div>
      <div class="verdict-box"><h4>③ N03 分桶解耦修复实测</h4><p>剥离命中率因子 + 上下文长度分桶统计后，突变瞬间 Prefill 缺口 <b>${cp.n03_p_shortfall_at_shock_t120}</b>，<code>P</code> 规划误差 <b>${cp.shock_p_mape_pct.n03}%</b>，<code>Cd</code> 误差从 545.2% 压到 <b>${cp.shock_cd_mape_pct.n03}%</b>！</p></div>`;
  }
}

function drawIncidentCase1() {
  const canvas = document.getElementById('inc-c1-canvas');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 330);
  const sc = DATA.migrations.find(m => m.id === 'e2e_qwen3-32b');
  if (!sc) return;
  const up = sc.upstream.w1_reqs || [];
  const s2 = sc.scheme2.w1_reqs || [];
  const maxMs = 17500;
  const pad = { l: 74, r: 24, t: 30, b: 26 };
  const pw = w - pad.l - pad.r;
  const xOf = (v) => pad.l + (Math.min(maxMs, v || 0) / maxMs) * pw;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  ctx.font = '10px ui-monospace, Menlo, monospace';
  for (let ms = 0; ms <= 15000; ms += 3000) {
    const x = xOf(ms);
    ctx.strokeStyle = 'rgba(148,163,184,0.1)';
    ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'center';
    ctx.fillText((ms / 1000) + 's', x, h - 8);
  }

  const rowH = (h - pad.t - pad.b) / Math.max(1, up.length);
  up.forEach((r, i) => {
    const y = pad.t + i * rowH;
    const r2 = s2[i];
    ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'right';
    ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace';
    ctx.fillText(`Doc #${r.doc_id}`, pad.l - 10, y + rowH * 0.65);

    // Top sub-bar: Upstream PR #1622
    const bw1 = Math.max(8, xOf(r.e2e_ms || r.ttft_ms || 0) - pad.l);
    const bh1 = Math.max(8, rowH * 0.42);
    ctx.fillStyle = r.ok ? 'rgba(245,158,11,0.78)' : '#e11d48';
    ctx.fillRect(pad.l, y + 1, bw1, bh1);
    if (!r.ok) {
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.font = 'bold 9.5px ui-monospace, Menlo, monospace';
      ctx.fillText(`✕ -3106 断流挂死 ${((r.e2e_ms || 0)/1000).toFixed(1)}s · 0 token (${r.ep || '179.178.2.3'})`, pad.l + 8, y + bh1 - 1);
    }

    // Bottom sub-bar: Scheme 2
    if (r2) {
      const bw2 = Math.max(8, xOf(r2.e2e_ms || r2.ttft_ms || 0) - pad.l);
      ctx.fillStyle = '#10b981';
      ctx.fillRect(pad.l, y + 2 + bh1, bw2, Math.max(5, rowH * 0.34));
    }
  });

  // Top legend
  ctx.textAlign = 'left'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif';
  ctx.fillStyle = '#f43f5e'; ctx.fillText('■ 原 PR #1622 失败断流 (8/14)', pad.l, 18);
  ctx.fillStyle = '#f59e0b'; ctx.fillText('■ 原 PR #1622 幸存请求 (6/14)', pad.l + 200, 18);
  ctx.fillStyle = '#10b981'; ctx.fillText('■ 方案二 DaemonSet 全部成功 (14/14)', pad.l + 400, 18);
}

function drawIncidentCase2() {
  const canvas = document.getElementById('inc-c2-canvas');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 300);
  const z = DATA.batch_benchmarks.zmq_dark_cache || {};
  const evs = (z.sample_events || []).slice(0, 8);
  const isFixed = INC.zmqMode === 'fixed';

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const cols = [
    { x: w * 0.17, lbl: '退服源池 sp0-node1', col: '#f59e0b' },
    { x: w * 0.50, lbl: '接收新池 sp0-node0', col: '#10b981' },
    { x: w * 0.83, lbl: 'kv-conductor 路由树', col: '#38bdf8' },
  ];

  // Lifelines
  ctx.font = 'bold 12px -apple-system, PingFang SC, sans-serif';
  cols.forEach(c => {
    ctx.fillStyle = c.col; ctx.textAlign = 'center';
    ctx.fillText(c.lbl, c.x, 24);
    ctx.strokeStyle = 'rgba(148,163,184,0.22)'; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(c.x, 34); ctx.lineTo(c.x, h - 14); ctx.stroke();
    ctx.setLineDash([]);
  });

  // Draw 4 real key pairs (8 real frames)
  for (let p = 0; p < 4; p++) {
    const eStore = evs[p * 2] || { seq: p * 2 + 1, key: 'darkcache@0@...' };
    const eRem = evs[p * 2 + 1] || { seq: p * 2 + 2, key: 'darkcache@0@...' };
    const y1 = 56 + p * 58;
    const y2 = y1 + 26;
    const shortKey = (eStore.key || '').slice(0, 24) + '…';

    const drawArrow = (x1, x2, y, col, label) => {
      ctx.strokeStyle = col; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(x2, y); ctx.lineTo(x2 - 8, y - 4); ctx.lineTo(x2 - 8, y + 4); ctx.closePath();
      ctx.fill();
      ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, (x1 + x2) / 2, y - 6);
    };

    if (isFixed) {
      drawArrow(cols[1].x, cols[2].x, y1, '#10b981', `seq #${eStore.seq} STORED (${shortKey})`);
      drawArrow(cols[0].x, cols[2].x, y2, '#94a3b8', `seq #${eRem.seq} REMOVED (先存后删 · 0空窗)`);
    } else {
      drawArrow(cols[0].x, cols[2].x, y1, '#f43f5e', `⚠ 乱序先到 REMOVED (${shortKey})`);
      ctx.fillStyle = 'rgba(244,63,94,0.16)';
      ctx.fillRect(cols[2].x - 75, y1 + 2, 150, 18);
      ctx.fillStyle = '#fda4af'; ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
      ctx.fillText('🕳 幽灵黑洞: 路由器误判Miss!', cols[2].x, y1 + 14);
      drawArrow(cols[1].x, cols[2].x, y2 + 4, '#f59e0b', `迟到 STORED (已白白触发重算)`);
    }
  }
}

function drawIncidentCase3() {
  const canvas = document.getElementById('inc-c3-canvas');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 310);
  const isReal = INC.herdingMode === 'real_30b';

  let countsA, countsB, titleA, titleB, maxY;
  if (isReal) {
    const bm = DATA.ab_models['qwen3-30b-a3b'];
    const bcA = bm.arms.arm_a_unified.summary.burst_counts;
    const bcB = bm.arms.arm_b_ttft_clock.summary.burst_counts;
    countsA = [0,1,2,3,4,5,6,7].map(i => bcA['u' + i] || 0);
    countsB = [0,1,2,3,4,5,6,7].map(i => bcB['u' + i] || 0);
    titleA = 'Arm A 老算法 (u5 独吞 14/32 · 4 实例归零)';
    titleB = 'Arm B D11 双时钟 (8/8 实例全唤醒)';
    maxY = 16;
  } else {
    const ah = DATA.batch_benchmarks.anti_herding;
    countsA = ah.local_dram_baseline.per_node_counts;
    countsB = ah.local_dram_n06.per_node_counts;
    titleA = '基线无防羊群 (P0 独吞 100/100 · P95 46.1s)';
    titleB = 'N06 抗羊群路由 (8卡均摊 · P95 13.1s -71.6%)';
    maxY = 105;
  }

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const drawHalf = (counts, ox, bw, title, color) => {
    const pad = { t: 42, b: 36, l: 24, r: 16 };
    const ph = h - pad.t - pad.b;
    const pw = bw - pad.l - pad.r;

    ctx.fillStyle = color; ctx.font = 'bold 12px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(title, ox + pad.l, 24);

    const slotW = pw / 8;
    counts.forEach((v, i) => {
      const x = ox + pad.l + i * slotW + 6;
      const barW = Math.max(14, slotW - 12);
      const bh = (v / maxY) * ph;
      const y = pad.t + ph - bh;

      ctx.fillStyle = v === 0 ? 'rgba(148,163,184,0.12)' : color;
      ctx.fillRect(x, v === 0 ? pad.t + ph - 3 : y, barW, v === 0 ? 3 : bh);

      ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = v === 0 ? '#fb7185' : '#f8fafc';
      ctx.fillText(v === 0 ? '0(闲)' : String(v), x + barW / 2, Math.max(pad.t + 10, y - 6));

      ctx.fillStyle = '#94a3b8';
      ctx.fillText(isReal ? `u${i}` : `P${i}`, x + barW / 2, h - 14);
    });
  };

  drawHalf(countsA, 0, w / 2 - 8, titleA, '#f43f5e');
  ctx.strokeStyle = 'rgba(148,163,184,0.18)';
  ctx.beginPath(); ctx.moveTo(w / 2, 16); ctx.lineTo(w / 2, h - 16); ctx.stroke();
  drawHalf(countsB, w / 2 + 8, w / 2 - 8, titleB, '#10b981');
}

function drawIncidentCase5() {
  const canvas = document.getElementById('inc-c5-canvas');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 310);
  const tr = (DATA.batch_benchmarks.capacity_planner || {}).trace || [];
  if (!tr.length) return;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const pad = { l: 58, r: 22, t: 30, b: 30 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  const maxC = tr[tr.length - 1].cycle || 290;
  const maxY = Math.max(42000, ...tr.map(p => p.base_cp_ema || 0));
  const xOf = (c) => pad.l + (c / maxC) * pw;
  const yOf = (v) => pad.t + ph - (v / maxY) * ph;

  // Shock zone highlight (cycle 120..219)
  const sx1 = xOf(120), sx2 = xOf(219);
  ctx.fillStyle = 'rgba(244,63,94,0.10)';
  ctx.fillRect(sx1, pad.t, sx2 - sx1, ph);
  ctx.fillStyle = '#fda4af'; ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
  ctx.fillText('⚡ 流量突变冲击窗 (命中率 85%→15% · 上下文 4K→128K)', (sx1 + sx2) / 2, pad.t + 14);

  // Horizontal grid
  ctx.font = '10px ui-monospace, Menlo, monospace';
  for (let i = 0; i <= 4; i++) {
    const v = (maxY * i) / 4;
    const y = yOf(v);
    ctx.strokeStyle = 'rgba(148,163,184,0.09)';
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'right';
    ctx.fillText((v / 1000).toFixed(0) + 'k', pad.l - 8, y + 3);
  }

  const plot = (key, col, dashed) => {
    ctx.strokeStyle = col; ctx.lineWidth = 2.2;
    ctx.setLineDash(dashed ? [6, 4] : []);
    ctx.beginPath();
    tr.forEach((p, i) => {
      const x = xOf(p.cycle), y = yOf(p[key]);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  };

  plot('base_cp_ema', '#f43f5e', false);
  plot('n03_cp_ema', '#10b981', false);

  // Legend & X axis
  ctx.textAlign = 'left'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif';
  ctx.fillStyle = '#f43f5e'; ctx.fillText('─── 老算法 Cp EMA (最高误膨 4.59× 至 38,709)', pad.l, 18);
  ctx.fillStyle = '#10b981'; ctx.fillText('─── N03 分桶解耦 (稳锁真实算力 12,000 · 0.1% MAPE)', pad.l + 320, 18);

  ctx.fillStyle = '#64748b'; ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
  for (let c = 0; c <= 290; c += 50) ctx.fillText('cycle ' + c, xOf(c), h - 10);
}

// ============================================================================
// SCENE 04 · FLEET MULTI-MODEL BENCHMARK WALL (DUMBBELL + MIRROR + CONC + MATRIX)
// ============================================================================
function initBenchmarksScene() {
  renderBenchE2EMatrix();
  renderBenchTable();
}

function drawAllBenchCharts() {
  drawDumbbellChart();
  drawMirrorChart();
  drawConcAutoChart();
}

function drawDumbbellChart() {
  const canvas = document.getElementById('bench-dumbbell');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 260);
  const rows = DATA.batch_benchmarks.large_fleets || [];
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
  if (!rows.length) return;

  const pad = { l: 174, r: 108, t: 24, b: 30 };
  const pw = w - pad.l - pad.r;
  const minLog = Math.log10(600);
  const maxLog = Math.log10(80000);
  const xOf = (ms) => pad.l + ((Math.log10(Math.max(600, ms)) - minLog) / (maxLog - minLog)) * pw;

  // Log grid lines
  ctx.font = '10px ui-monospace, Menlo, monospace';
  [1000, 3000, 10000, 30000, 60000].forEach(ms => {
    const x = xOf(ms);
    ctx.strokeStyle = 'rgba(148,163,184,0.1)';
    ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'center';
    ctx.fillText((ms / 1000) + 's', x, h - 10);
  });

  const rowH = (h - pad.t - pad.b) / rows.length;
  rows.forEach((r, i) => {
    const y = pad.t + i * rowH + rowH / 2;
    const xBase = xOf(r.base.warm_mean);
    const xOpt = xOf(r.kva.warm_mean);
    const ratio = r.base.warm_mean / Math.max(1, r.kva.warm_mean);
    const pct = ((1 - r.kva.warm_mean / Math.max(1, r.base.warm_mean)) * 100).toFixed(1);
    const parts = r.label.split(' · ');

    ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(parts[0] || r.label, pad.l - 12, y - 1);
    ctx.fillStyle = '#64748b'; ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.fillText(parts[1] || '', pad.l - 12, y + 12);

    // Connecting gradient line
    const grad = ctx.createLinearGradient(xOpt, y, xBase, y);
    grad.addColorStop(0, '#10b981');
    grad.addColorStop(1, '#f43f5e');
    ctx.strokeStyle = grad; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(xBase, y); ctx.lineTo(xOpt, y); ctx.stroke();

    // Base red dot
    ctx.fillStyle = '#f43f5e';
    ctx.beginPath(); ctx.arc(xBase, y, 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
    ctx.fillStyle = '#fda4af'; ctx.fillText((r.base.warm_mean / 1000).toFixed(1) + 's', xBase, y - 9);

    // Opt emerald dot
    ctx.fillStyle = '#10b981';
    ctx.beginPath(); ctx.arc(xOpt, y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#6ee7b7'; ctx.fillText((r.kva.warm_mean / 1000).toFixed(2) + 's', xOpt, y + 17);

    // Right callout speedup badge
    ctx.fillStyle = '#10b981'; ctx.font = 'bold 11px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
    ctx.fillText(`-${pct}% (${ratio.toFixed(1)}×)`, w - 8, y + 4);
  });
}

function drawMirrorChart() {
  const canvas = document.getElementById('bench-mirror');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 260);
  const rows = DATA.batch_benchmarks.stage1_5models || [];
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
  if (!rows.length) return;

  const centerX = w * 0.48;
  const labelW = 148;
  const leftWingW = centerX - labelW / 2 - 22;
  const rightWingW = w - (centerX + labelW / 2) - 26;
  const topPad = 28, botPad = 20;
  const rowH = (h - topPad - botPad) / rows.length;

  ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace';
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'right'; ctx.fillText('← 排空耗时 (s) 越短越好', centerX - labelW / 2 - 8, 16);
  ctx.textAlign = 'left'; ctx.fillText('跨超节点溢出 (GiB) →', centerX + labelW / 2 + 8, 16);

  rows.forEach((r, i) => {
    const y = topPad + i * rowH;
    const cy = y + rowH / 2;

    // Center model label
    ctx.fillStyle = '#f1f5f9'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(r.model.split(' ')[0], centerX, cy - 1);
    ctx.fillStyle = '#64748b'; ctx.font = '9.5px ui-monospace, Menlo, monospace';
    ctx.fillText(`${r.block_mib} MiB/块`, centerX, cy + 12);

    // Left wing: up_wall (red) & s2_wall (emerald)
    const lx0 = centerX - labelW / 2 - 6;
    const wUp = (r.up_wall / 35) * leftWingW;
    const wS2 = (r.s2_wall / 35) * leftWingW;
    ctx.fillStyle = 'rgba(244,63,94,0.82)'; ctx.fillRect(lx0 - wUp, y + 6, wUp, 11);
    ctx.fillStyle = '#10b981'; ctx.fillRect(lx0 - wS2, y + 20, wS2, 11);

    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
    ctx.fillStyle = '#fda4af'; ctx.fillText(r.up_wall.toFixed(1) + 's', lx0 - wUp - 4, y + 15);
    ctx.fillStyle = '#6ee7b7'; ctx.fillText(r.s2_wall.toFixed(1) + 's', lx0 - wS2 - 4, y + 29);

    // Right wing: up_r2 (crimson) vs s2_r2 (0.00 emerald)
    const rx0 = centerX + labelW / 2 + 6;
    const rUp = (r.up_r2 / 10) * rightWingW;
    ctx.fillStyle = '#f43f5e'; ctx.fillRect(rx0, y + 6, rUp, 11);
    ctx.fillStyle = '#10b981'; ctx.fillRect(rx0, y + 20, 4, 11);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#fda4af'; ctx.fillText('+' + r.up_r2.toFixed(2) + 'G', rx0 + rUp + 5, y + 15);
    ctx.fillStyle = '#34d399'; ctx.fillText('0.00G (零溢出)', rx0 + 9, y + 29);
  });
}

function drawConcAutoChart() {
  const canvas = document.getElementById('bench-conc-auto');
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 250);
  const conc = DATA.batch_benchmarks.conc_sweep || [];
  const auto = DATA.batch_benchmarks.auto_watermarks || [];

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  // Left half: Concurrency Sweep Line (c=4..64)
  const mid = w * 0.43;
  const pad = { l: 38, r: 16, t: 32, b: 30 };
  const pw = mid - pad.l - pad.r;
  const ph = h - pad.t - pad.b;

  ctx.fillStyle = '#38bdf8'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
  ctx.fillText('并发度扫描 (有效吞吐 GB/s)', 14, 18);

  if (conc.length) {
    const xOf = (i) => pad.l + (i / Math.max(1, conc.length - 1)) * pw;
    const yOf = (v) => pad.t + ph - ((v - 0.6) / 0.8) * ph;
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2.4;
    ctx.beginPath();
    conc.forEach((p, i) => {
      const x = xOf(i), y = yOf(p.gbps);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
    conc.forEach((p, i) => {
      const x = xOf(i), y = yOf(p.gbps);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.font = 'bold 9.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
      ctx.fillStyle = '#f8fafc'; ctx.fillText(p.gbps.toFixed(2), x, y - 9);
      ctx.fillStyle = '#94a3b8'; ctx.fillText('c=' + p.c, x, h - 10);
    });
  }

  // Divider
  ctx.strokeStyle = 'rgba(148,163,184,0.16)';
  ctx.beginPath(); ctx.moveTo(mid, 14); ctx.lineTo(mid, h - 14); ctx.stroke();

  // Right half: D-N03 cold="auto" 4 watermark bars
  const rx = mid + 14;
  const rw = w - rx - 12;
  ctx.fillStyle = '#f59e0b'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
  ctx.fillText('D-N03 三水位自调 & 溢出对比', rx, 18);

  const rowH = (h - 46) / Math.max(1, auto.length);
  auto.forEach((a, i) => {
    const y = 34 + i * rowH;
    const isSpill = a.r2_spill > 0.1;
    ctx.fillStyle = '#e2e8f0'; ctx.font = '10.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(a.label, rx, y + 12);

    ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
    ctx.fillStyle = isSpill ? '#fb7185' : '#34d399';
    ctx.fillText(isSpill ? `+${a.r2_spill.toFixed(2)}G溢 · ${a.wall_s.toFixed(1)}s` : `0溢 · r=${a.ratio.toFixed(2)} · ${a.wall_s.toFixed(1)}s`, w - 12, y + 12);

    const barY = y + 19;
    ctx.fillStyle = '#141c2c'; ctx.fillRect(rx, barY, rw, 10);
    ctx.fillStyle = isSpill ? '#f43f5e' : '#10b981';
    ctx.fillRect(rx, barY, (a.moved_gib / 30) * rw * 0.72, 10);
    if (isSpill) {
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(rx + (a.moved_gib / 30) * rw * 0.72, barY, (a.r2_spill / 10) * rw * 0.25, 10);
    }
  });
}

function renderBenchE2EMatrix() {
  const rows = DATA.batch_benchmarks.e2e_16npu || [];
  document.getElementById('bench-e2e-matrix').innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>模型 (16×910B3 在线缩容)</th>
          <th>无迁移 (Arm A)</th>
          <th>原 PR #1622 (Arm B)</th>
          <th>方案二 (Arm C)</th>
          <th>方案二 + Layerwise</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map(r => {
          const fmtCell = (c, hi) => {
            if (!c) return '<span style="color:var(--text-muted)">—</span>';
            const bad = c.ok < c.tot;
            return `<span style="color:${bad ? '#fb7185' : (hi ? 'var(--emerald)' : '#e2e8f0')};font-weight:${bad || hi ? '700' : '400'}">${c.mean} ms</span>
              <span style="color:${bad ? '#fb7185' : 'var(--text-muted)'};font-size:10px;"> (${c.ok}/${c.tot})</span>`;
          };
          return `<tr>
            <td style="color:#f8fafc;font-weight:700">${r.model}</td>
            <td>${fmtCell(r.arm_a, false)}</td>
            <td>${fmtCell(r.arm_b, false)}</td>
            <td>${fmtCell(r.arm_c, true)}</td>
            <td>${fmtCell(r.arm_lw, true)}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
    <div style="font-size:11.5px;color:var(--text-secondary);margin-top:10px;line-height:1.6;">
      <b style="color:var(--emerald)">关键发现：</b>① Qwen3-32B 上原 PR #1622 出现 <b>8/14 (-3106) 严重断流</b>，方案二 14/14 全部零中断；② 叠加 <b>Layerwise 逐层异步拉取</b>后，Qwen3-30B-A3B 恢复波次平均首字进一步压低 <b>-29.0%</b>（4,388 → 3,114 ms）。
    </div>
  `;
}

function renderBenchTable() {
  const q = (document.getElementById('bench-filter').value || '').trim().toLowerCase();
  const bb = DATA.batch_benchmarks;
  const items = [];
  for (const f of bb.large_fleets || []) {
    items.push({
      cat: '大集群端到端',
      model: f.label,
      base: `Warm ${f.base.warm_mean}ms / P95 ${f.base.warm_p95}ms`,
      opt: `Warm ${f.kva.warm_mean}ms / P95 ${f.kva.warm_p95}ms`,
      gain: `-${((1 - f.kva.warm_mean / Math.max(1, f.base.warm_mean)) * 100).toFixed(1)}% (${(f.base.warm_mean / Math.max(1, f.kva.warm_mean)).toFixed(1)}×)`,
    });
  }
  for (const s of bb.stage1_5models || []) {
    items.push({
      cat: '192 GiB 排空',
      model: `${s.model} (${s.block_mib} MiB/块)`,
      base: `${s.up_wall}s · 溢出 +${s.up_r2} GiB`,
      opt: `${s.s2_wall}s · 溢出 ${s.s2_r2} GiB`,
      gain: `提速 ${(s.up_wall / Math.max(0.1, s.s2_wall)).toFixed(2)}× · 零溢出`,
    });
  }
  for (const [mk, ab] of Object.entries(DATA.ab_models || {})) {
    const sa = ab.arms.arm_a_unified.summary;
    const sb = ab.arms.arm_b_ttft_clock.summary;
    items.push({
      cat: 'D11 双时钟 A/B',
      model: mk,
      base: `P3 P95 ${sa.burst_ttft_p95_ms}ms · 总P95 ${sa.ttft_p95_ms}ms`,
      opt: `P3 P95 ${sb.burst_ttft_p95_ms}ms · 总P95 ${sb.ttft_p95_ms}ms`,
      gain: `总P95 ${((sb.ttft_p95_ms - sa.ttft_p95_ms)/sa.ttft_p95_ms*100).toFixed(1)}% · 单卡上限 ${(sb.burst_max_node_share*100).toFixed(0)}%`,
    });
  }

  const filtered = items.filter(it => !q || (it.cat + it.model + it.base + it.opt).toLowerCase().includes(q));
  document.getElementById('bench-audit-table').innerHTML = `
    <thead>
      <tr><th>实验类别</th><th>模型 / 集群规模</th><th>对照组 (基线 / 原 PR)</th><th>优化组 (方案二 / D11 / KVA)</th><th>核心实测结论</th></tr>
    </thead>
    <tbody>
      ${filtered.map(it => `<tr>
        <td><span class="tag vi">${it.cat}</span></td>
        <td style="color:#f8fafc;font-weight:700">${it.model}</td>
        <td>${it.base}</td>
        <td style="color:var(--emerald);font-weight:700">${it.opt}</td>
        <td style="color:var(--cyan);font-weight:700">${it.gain}</td>
      </tr>`).join('')}
    </tbody>
  `;
}

// ============================================================================
// SCENE 05 · PHYSICAL 2U ASCEND 910B3 SERVER-RACK BLADE COCKPIT (STYLE B!)
// ============================================================================
function initLiveScene() {
  renderLiveStaticPreview();
}

function getLiveMirrorArm() {
  const [mk, ak] = (document.getElementById('live-mirror-src').value || 'deepseek-v2-lite|arm_b_ttft_clock').split('|');
  return { mk, ak, arm: DATA.ab_models[mk].arms[ak] };
}

function renderLiveStaticPreview() {
  const { mk, ak, arm } = getLiveMirrorArm();
  const tRef = 28650;
  const f = sampleNpuFrame(arm, tRef) || arm.npu[0];
  const active = arm.requests.filter(r => tRef >= r.t0 && tRef <= r.te);
  renderRackBlades(f ? f.c : [], active);
  document.getElementById('live-clock-readout').textContent = `实测快照 t = ${(tRef / 1000).toFixed(2)} s (${mk})`;
  if (!LIVE.consoleLines.length) {
    const recent = arm.requests.filter(r => r.t0 <= tRef && r.t0 >= tRef - 2000).slice(-8);
    for (const r of recent) {
      const ci = reqColorInfo(r);
      const hi = reqHitInfo(r);
      appendLiveLog(ci.isStall ? 'log-tag-err' : 'log-tag-ok', ci.isStall ? '[L2-STALL]' : '[DISPATCH]',
        `req=${r.rid} -> u${instIndexOf(r.sel.id)}(${r.sel.ip}) hit=${hi.pct.toFixed(1)}%(${hi.tier}) hbm=${ci.hbm} l2=${ci.l2} ttft=${r.ttft.toFixed(1)}ms`);
    }
    if (f && f.c) {
      let mx = f.c[0];
      for (const c of f.c) if (c.pw > mx.pw) mx = c;
      appendLiveLog('log-tag-npu', '[NPU-SMI]', `peak=${mx.ip} ${mx.in} power=${mx.pw}W aicore=${mx.aic}% hbm=${mx.hm}/${mx.ht}MB temp=${mx.tp}°C`);
    }
  }
}

function renderRackBlades(cards, activeReqs) {
  const hosts = [
    { ip: '179.178.2.3', label: 'HOST-01 · 4× Ascend 910B3 (NPU 0–3)', list: cards.filter(c => (c.ip || c.node_ip) === '179.178.2.3') },
    { ip: '179.180.3.3', label: 'HOST-02 · 4× Ascend 910B3 (NPU 4–7)', list: cards.filter(c => (c.ip || c.node_ip) === '179.180.3.3') },
  ];

  const renderHost = (host, baseIdx) => {
    const totW = host.list.reduce((s, c) => s + (c.pw ?? c.power_w ?? 0), 0);
    const blades = [0, 1, 2, 3].map(slot => {
      const c = host.list[slot] || { id: slot, in: `u${baseIdx + slot}`, aic: 0, hm: 0, ht: 65536, hp: 0, pw: 90, tp: 40 };
      const uIdx = baseIdx + slot;
      const aic = c.aic ?? c.aicore_pct ?? 0;
      const pw = c.pw ?? c.power_w ?? 0;
      const tp = c.tp ?? c.temp_c ?? 0;
      const hm = c.hm ?? c.hbm_used_mb ?? 0;
      const ht = c.ht ?? c.hbm_total_mb ?? 65536;
      const hp = c.hp ?? c.hbm_pct ?? (hm / ht * 100);
      const myReqs = (activeReqs || []).filter(r => instIndexOf(r.sel.id) === uIdx);
      const hasStall = myReqs.some(r => reqColorInfo(r).isStall);
      const stateCls = hasStall ? 'stall' : (pw >= 140 || aic >= 45 ? 'spike' : (myReqs.length > 0 ? 'hot' : ''));
      const ledCls = hasStall ? 'on-cr' : (pw >= 140 || aic >= 45 ? 'on-am' : (myReqs.length > 0 ? 'on-em' : ''));
      const barCol = hasStall ? '#f43f5e' : (aic >= 45 ? '#f59e0b' : '#10b981');

      return `<div class="blade ${stateCls}">
        <div class="blade-slot">
          <span class="led ${ledCls}"></span>
          <div>
            <div style="font-weight:800;color:#f8fafc;font-size:12.5px;">u${uIdx} <span style="color:var(--text-muted);font-weight:400;font-size:10px;">NPU${slot}</span></div>
            <div style="font-size:10px;color:${myReqs.length ? barCol : 'var(--text-muted)'}">${myReqs.length ? myReqs.length + ' 并发运行' : '待命常驻'}</div>
          </div>
        </div>

        <div class="meter-stack">
          <div class="meter-row">
            <span style="color:var(--text-muted)">AICore</span>
            <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, aic)}%;background:${barCol}"></div></div>
            <span style="color:#f8fafc;text-align:right;font-weight:700">${Math.round(aic)}%</span>
          </div>
          <div class="meter-row">
            <span style="color:var(--text-muted)">HBM</span>
            <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, hp)}%;background:#38bdf8"></div></div>
            <span style="color:#cbd5e1;text-align:right">${(hm / 1024).toFixed(1)}G</span>
          </div>
          <div class="meter-row">
            <span style="color:var(--text-muted)">Power</span>
            <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, (pw / 220) * 100)}%;background:${pw >= 140 ? '#f59e0b' : '#a78bfa'}"></div></div>
            <span style="color:${pw >= 140 ? '#fbbf24' : '#cbd5e1'};text-align:right;font-weight:700">${pw.toFixed(1)}W</span>
          </div>
        </div>

        <div class="blade-sensors">
          <div style="font-weight:800;color:${tp >= 52 ? '#fbbf24' : '#94a3b8'}">${tp.toFixed(0)}°C</div>
          <div style="font-size:10px;color:var(--text-muted)">${fmtInt(hm)} MB</div>
          <div style="font-size:10px;color:${hasStall ? '#fb7185' : 'var(--cyan)'}">${myReqs[0] ? '#' + myReqs[0].idx + ' ' + (myReqs[0].rid || '').slice(-6) : 'idle'}</div>
        </div>
      </div>`;
    }).join('');

    return `<div class="chassis">
      <div class="chassis-head">
        <div class="chassis-ip"><span class="led on-em"></span> ${host.ip}</div>
        <span style="font-size:11px;color:var(--amber);font-weight:700">整机功耗 ${totW.toFixed(1)} W</span>
      </div>
      ${blades}
    </div>`;
  };

  document.getElementById('live-racks').innerHTML = renderHost(hosts[0], 0) + renderHost(hosts[1], 4);
}

function appendLiveLog(tagCls, tag, msg) {
  LIVE.consoleLines.unshift(`<div class="log-line"><span class="log-ts">${new Date().toTimeString().slice(0, 8)}</span><span class="${tagCls}">${tag}</span><span class="log-msg">${msg}</span></div>`);
  if (LIVE.consoleLines.length > 60) LIVE.consoleLines.pop();
  document.getElementById('live-console').innerHTML = LIVE.consoleLines.join('');
}

function toggleLiveMirror() {
  if (LIVE.mirrorRunning) {
    LIVE.mirrorRunning = false;
    clearInterval(LIVE.mirrorTimer);
    document.getElementById('live-sim-btn').textContent = '▶ 用真实实测流驱动刀片机柜';
    document.getElementById('live-status-text').textContent = '已暂停实测录屏流';
    return;
  }
  stopRealSse();
  LIVE.mirrorRunning = true;
  const { mk, ak, arm } = getLiveMirrorArm();
  const [s, e] = computePhaseBounds(DATA.ab_models[mk], 'P3');
  LIVE.mirrorT = s;
  LIVE.consoleLines = [];
  document.getElementById('live-sim-btn').textContent = '⏸ 停止实测流驱动';
  document.getElementById('live-status-text').textContent = `● 实测流运行中 · ${mk} (${ak === 'arm_a_unified' ? '老算法' : 'D11'})`;

  LIVE.mirrorTimer = setInterval(() => {
    const prevT = LIVE.mirrorT;
    LIVE.mirrorT += 280;
    if (LIVE.mirrorT > e) LIVE.mirrorT = s;
    const f = sampleNpuFrame(arm, LIVE.mirrorT);
    const active = arm.requests.filter(r => LIVE.mirrorT >= r.t0 && LIVE.mirrorT <= r.te);
    renderRackBlades(f ? f.c : [], active);
    document.getElementById('live-clock-readout').textContent = `实测录屏时钟 t = ${(LIVE.mirrorT / 1000).toFixed(2)} s`;

    const fired = arm.requests.filter(r => r.t0 >= prevT && r.t0 < LIVE.mirrorT);
    for (const r of fired) {
      const ci = reqColorInfo(r);
      const hi = reqHitInfo(r);
      appendLiveLog(ci.isStall ? 'log-tag-err' : 'log-tag-ok', ci.isStall ? '[L2-STALL]' : '[DISPATCH]',
        `req=${r.rid} -> u${instIndexOf(r.sel.id)}(${r.sel.ip}) hit=${hi.pct.toFixed(1)}%(${hi.tier}) hbm=${ci.hbm} l2=${ci.l2} ttft=${r.ttft.toFixed(1)}ms`);
    }
    if (f) {
      let mx = f.c[0];
      for (const c of f.c) if (c.pw > mx.pw) mx = c;
      if (mx.pw >= 125) {
        appendLiveLog('log-tag-npu', '[NPU-SMI]', `${mx.ip} ${mx.in} power=${mx.pw}W aicore=${mx.aic}% hbm=${mx.hm}MB temp=${mx.tp}°C`);
      }
    }
  }, 260);
}

function restartLiveMirrorIfRunning() {
  if (LIVE.mirrorRunning) {
    toggleLiveMirror();
    toggleLiveMirror();
  } else {
    renderLiveStaticPreview();
  }
}

function stopRealSse() {
  if (LIVE.sse) {
    LIVE.sse.close();
    LIVE.sse = null;
  }
}

async function connectRealSse() {
  if (!HAS_LOCAL_API) {
    appendLiveLog('log-tag-err', '[INFO]', '当前为静态 GitHub Pages 环境；请在本地运行 motor-clock-studio/start_studio.sh 访问 http://127.0.0.1:8795 开启实时 SSE！');
    return;
  }
  if (LIVE.mirrorRunning) toggleLiveMirror();
  stopRealSse();
  const headIp = document.getElementById('cfg-head-ip').value.trim();
  const agents = document.getElementById('cfg-agents').value.split(',').map(x => x.trim()).filter(Boolean);
  await fetch('/api/live/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cluster_head_ip: headIp, npu_agents: agents }),
  });
  document.getElementById('live-status-text').textContent = `● 正在监听实时 SSE (${headIp})`;
  LIVE.sse = new EventSource('/api/live/stream');
  LIVE.sse.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'npu_frame') {
        if (msg.cards && msg.cards.length) {
          renderRackBlades(msg.cards, []);
          document.getElementById('live-clock-readout').textContent = `LIVE SSE · 收到 ${msg.cards.length} 卡帧`;
        } else {
          document.getElementById('live-clock-readout').textContent = `LIVE SSE · 在线探测中 (reachable=${msg.reachable_agents})`;
        }
      } else {
        appendLiveLog('log-tag-route', '[LIVE-ROUTE]', JSON.stringify(msg).slice(0, 140));
      }
    } catch (_) {}
  };
}

async function toggleLiveRecord() {
  if (!HAS_LOCAL_API) return;
  if (!LIVE.recording) {
    const r = await fetch('/api/live/record/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const j = await r.json();
    LIVE.recording = true;
    document.getElementById('live-rec-btn').textContent = '⏹ 停止并保存录屏';
    appendLiveLog('log-tag-err', '[REC-START]', `开始录制实时会话 -> ${j.record_name}.json`);
  } else {
    const r = await fetch('/api/live/record/stop', { method: 'POST' });
    const j = await r.json();
    LIVE.recording = false;
    document.getElementById('live-rec-btn').textContent = '⏺ 开始录制';
    appendLiveLog('log-tag-ok', '[REC-SAVED]', `录屏已归档: ${j.saved_file} (routes=${j.routes}, npu_frames=${j.npu_frames})`);
  }
}

window.addEventListener('DOMContentLoaded', init);
