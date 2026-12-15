/* ============================================================================
   SHARED REAL-HARDWARE ENGINE UTILITIES (Used by all 4 standalone demo pages)
   100% Real Ascend 910B3 Hardware Traces (179.178.2.3 & 179.180.3.3)
   ============================================================================ */

let DATA = null;
let HAS_LOCAL_API = false;
let MODAL_PAYLOAD = null;
let MODAL_FILENAME = 'motor_kv_real_data.json';

async function loadStudioData() {
  try {
    const h = await fetch('/api/health', { signal: AbortSignal.timeout(1100) });
    if (h.ok) {
      const j = await h.json();
      HAS_LOCAL_API = Boolean(j && j.ok);
    }
  } catch (_) {
    HAS_LOCAL_API = false;
  }

  const urls = HAS_LOCAL_API
    ? ['/api/datasets', 'data/studio_data.json', '../motor-dual-clock-live-replay/data/studio_data.json']
    : ['data/studio_data.json', '../motor-dual-clock-live-replay/data/studio_data.json', './data/studio_data.json'];

  for (const u of urls) {
    try {
      const r = await fetch(u);
      if (r.ok) {
        DATA = await r.json();
        return DATA;
      }
    } catch (_) {}
  }
  return null;
}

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

function fmtInt(v) {
  if (v == null || isNaN(v)) return '—';
  return Math.round(v).toLocaleString('en-US');
}

function showTip(ev, html) {
  const el = document.getElementById('float-tip');
  if (!el) return;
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
  const el = document.getElementById('float-tip');
  if (el) el.style.display = 'none';
}

function openJsonModal(title, obj, filename) {
  MODAL_PAYLOAD = obj;
  MODAL_FILENAME = filename || 'motor_kv_real_data.json';
  const t = document.getElementById('json-modal-title');
  const pre = document.getElementById('json-modal-pre');
  const m = document.getElementById('json-modal');
  if (!t || !pre || !m) return;
  t.textContent = '🧬 ' + title;
  const s = JSON.stringify(obj, null, 2);
  pre.textContent = s.length > 90000
    ? s.slice(0, 90000) + '\n\n... (完整文件共 ' + s.length.toLocaleString() + ' 字节，请点右上角「下载 .json」获取全量原始数据)'
    : s;
  m.classList.add('open');
}

function closeJsonModal() {
  const m = document.getElementById('json-modal');
  if (m) m.classList.remove('open');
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

function copyText(str) {
  navigator.clipboard.writeText(str);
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

function ensureModalAndTooltip() {
  if (!document.getElementById('float-tip')) {
    const tip = document.createElement('div');
    tip.id = 'float-tip';
    tip.className = 'float-tip';
    document.body.appendChild(tip);
  }
  if (!document.getElementById('json-modal')) {
    const m = document.createElement('div');
    m.id = 'json-modal';
    m.className = 'modal-backdrop';
    m.onclick = (e) => { if (e.target === m) closeJsonModal(); };
    m.innerHTML = `<div class="modal-card">
      <div class="panel-head">
        <div class="panel-title" id="json-modal-title">🧬 原始硬件数据 JSON 凭证</div>
        <div style="display:flex;gap:8px;">
          <button class="btn sm primary" onclick="downloadModalJson()">📥 下载 .json</button>
          <button class="btn sm" onclick="copyModalJson()">📋 复制</button>
          <button class="btn sm" onclick="closeJsonModal()">✕ 关闭</button>
        </div>
      </div>
      <pre id="json-modal-pre" class="modal-pre"></pre>
    </div>`;
    document.body.appendChild(m);
  }
}

/* ============================================================================
   COLLAPSIBLE SYNTAX-HIGHLIGHTED USER_CONFIG ENGINE (ZERO-COMMENT PURE COPY!)
   ============================================================================ */
const CFG_PURE_REGISTRY = {};

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightConfigLine(code, format) {
  if (!code) return '';
  if (format === 'ini' || format === 'conf') {
    const eq = code.indexOf('=');
    if (eq > 0) {
      const lhs = code.slice(0, eq);
      const rhs = code.slice(eq + 1);
      return `<span class="tok-ini-k">${escHtml(lhs)}</span><span class="tok-punc">=</span><span class="tok-ini-v">${escHtml(rhs)}</span>`;
    }
    return `<span class="tok-str">${escHtml(code)}</span>`;
  }
  if (format === 'shell') {
    return escHtml(code)
      .replace(/(--[a-zA-Z0-9_-]+)/g, '<span class="tok-key">$1</span>')
      .replace(/(".*?")/g, '<span class="tok-str">$1</span>');
  }
  // JSON single-line syntax highlighter
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < n && (code[j] !== '"' || code[j - 1] === '\\')) j++;
      const str = code.slice(i, j + 1);
      let k = j + 1;
      while (k < n && code[k] === ' ') k++;
      const cls = code[k] === ':' ? 'tok-key' : 'tok-str';
      out += `<span class="${cls}">${escHtml(str)}</span>`;
      i = j + 1;
      continue;
    }
    if (/[0-9-]/.test(ch) && (i === 0 || /[\s:,\[]/.test(code[i - 1]))) {
      let j = i + 1;
      while (j < n && /[0-9.eE+-]/.test(code[j])) j++;
      out += `<span class="tok-num">${escHtml(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    const rest = code.slice(i);
    const bm = rest.match(/^(true|false|null)\b/);
    if (bm) {
      out += `<span class="tok-bool">${bm[1]}</span>`;
      i += bm[1].length;
      continue;
    }
    if ('{}[],:'.includes(ch)) {
      out += `<span class="tok-punc">${escHtml(ch)}</span>`;
      i++;
      continue;
    }
    out += escHtml(ch);
    i++;
  }
  return out;
}

/**
 * Render a collapsible, syntax-highlighted, line-annotated config viewer.
 * Copying or downloading ALWAYS strips all comments and line numbers — pure config only!
 * @param {object} opts { id, title, filename, format:'json'|'ini'|'shell', tone:'good'|'warn'|'bad'|'', badge, badgeCls, note, open, lines:[{code, comment?, hl?:'good'|'warn'|'bad'}] }
 */
function renderUserConfigBlock(opts) {
  const id = opts.id;
  const fmt = opts.format || 'json';
  const cmtPrefix = (fmt === 'json') ? '// ' : '# ';
  const pureText = opts.lines.map(l => l.code).join('\n');
  CFG_PURE_REGISTRY[id] = { text: pureText, filename: opts.filename || 'user_config.json' };

  const rows = opts.lines.map((l, idx) => {
    const hlCls = l.hl ? (' hl-' + l.hl) : '';
    const cmtHtml = l.comment ? `<span class="cfg-cmt" data-cmt="${escAttr(cmtPrefix + l.comment)}"></span>` : '';
    return `<div class="cfg-line${hlCls}"><span class="cfg-ln" data-ln="${idx + 1}"></span><span class="cfg-src">${highlightConfigLine(l.code, fmt)}</span>${cmtHtml}</div>`;
  }).join('');

  const toneCls = opts.tone ? (' tone-' + opts.tone) : '';
  const forceOpen = typeof location !== 'undefined' && location.search.includes('open_cfg=1');
  const openAttr = (opts.open || forceOpen) ? ' open' : '';
  return `<details class="cfg-details${toneCls}" id="cfg-${id}"${openAttr}>
    <summary class="cfg-summary">
      <div class="cfg-sum-left">
        <span class="cfg-chev">▸</span>
        <span>⚙️ ${escHtml(opts.title)}</span>
        <span class="cfg-file-pill">${escHtml(opts.filename || 'user_config.json')}</span>
        ${opts.badge ? `<span class="tag ${opts.badgeCls || 'cy'}">${escHtml(opts.badge)}</span>` : ''}
      </div>
      <div class="cfg-sum-actions">
        <button type="button" class="btn sm primary" onclick="event.preventDefault();event.stopPropagation();copyPureConfig('${id}', this)">📋 复制纯配置（无注释）</button>
        <button type="button" class="btn sm" onclick="event.preventDefault();event.stopPropagation();downloadPureConfig('${id}')">📥 下载</button>
      </div>
    </summary>
    <div class="cfg-body">
      <div class="cfg-legend">
        <div class="cfg-legend-dots">
          <span class="cfg-dot"><i style="background:#10b981"></i>生产优化 / 核心修复</span>
          <span class="cfg-dot"><i style="background:#f59e0b"></i>按模型 / 集群调优</span>
          <span class="cfg-dot"><i style="background:#f43f5e"></i>旧版痛点 / 易踩坑项</span>
        </div>
        <span style="color:#6ee7b7;font-weight:600;">✓ 复制或拖选均自动剔除注释与行号，可直接粘贴上线</span>
      </div>
      ${opts.note ? `<div style="padding:8px 14px;font-size:11.8px;color:#cbd5e1;background:rgba(56,189,248,0.05);border-bottom:1px solid var(--border-subtle);line-height:1.55;">${opts.note}</div>` : ''}
      <div class="cfg-code-scroll">${rows}</div>
    </div>
  </details>`;
}

function copyPureConfig(id, btn) {
  const entry = CFG_PURE_REGISTRY[id];
  if (!entry) return;
  const done = () => {
    if (!btn) return;
    const orig = btn.dataset.orig || btn.textContent;
    btn.dataset.orig = orig;
    btn.textContent = '✅ 已复制纯配置（不含注释）';
    setTimeout(() => { btn.textContent = orig; }, 1800);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(entry.text).then(done).catch(() => {
      fallbackCopyPure(entry.text); done();
    });
  } else {
    fallbackCopyPure(entry.text); done();
  }
}

function fallbackCopyPure(txt) {
  const ta = document.createElement('textarea');
  ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } catch (_) {}
  document.body.removeChild(ta);
}

function downloadPureConfig(id) {
  const entry = CFG_PURE_REGISTRY[id];
  if (!entry) return;
  const mime = entry.filename.endsWith('.json') ? 'application/json' : 'text/plain';
  const blob = new Blob([entry.text + '\n'], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = entry.filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/**
 * Helper: build complete MindIE-Motor user_config.json annotated lines for any model & arm ('a' | 'b' | 'c').
 */
function buildMotorUserConfigLines(modelKey, armMode) {
  const meta = {
    'deepseek-v2-lite': {
      modelPath: '/mnt/weight/DeepSeek-V2-Lite-Chat',
      blockMb: '3.8',
      blockCmt: 'DeepSeek-V2-Lite 27L MLA 单块 (128 tok) = 3.8 MiB，仅 MoE/Dense 的 1/3~1/10',
      xfer: 'bulk',
      xferCmt: 'MLA 单块小，整块拉取已足够快（亦可切 layerwise）',
      rlsPath: '/d11/conf/rls_profile_deepseek-v2-lite_arm_c_production.json',
    },
    'qwen3-30b-a3b': {
      modelPath: '/mnt/weight/home-weights/Qwen3-30B-A3B-w8a8',
      blockMb: '6.0',
      blockCmt: 'Qwen3-30B-A3B 48L GQA (TP=2) 每卡单块 = 6.0 MiB（每 tok 96 KiB，胖 3.16×）',
      xfer: 'layerwise',
      xferCmt: '★ 稀疏 MoE 必开 layerwise，把逐层拉取与逐层计算重叠，抵消 host_tcp 带宽瓶颈',
      rlsPath: '/d11/conf/rls_profile_qwen3-30b-a3b_arm_c_production.json',
    },
    'qwen3-32b': {
      modelPath: '/mnt/weight/home-weights/Qwen3-32B',
      blockMb: '40.0',
      blockCmt: 'Qwen3-32B BF16 64L Dense (TP=2) 每卡单块高达 40.0 MiB，必须精准填报体积',
      xfer: 'layerwise',
      xferCmt: '★ 大稠密模型单块 40 MiB，必开 layerwise 逐层异步拉取降低恢复首字 -10.5%',
      rlsPath: '/d11/conf/rls_profile_qwen3-32b_arm_c_production.json',
    },
  }[modelKey] || {
    modelPath: '/mnt/weight/DeepSeek-V2-Lite-Chat', blockMb: '3.8', blockCmt: '每 128-token KV 块体积 (MiB)',
    xfer: 'layerwise', xferCmt: 'layerwise 逐层流水', rlsPath: '/d11/conf/rls_profile.json',
  };

  const lines = [
    { code: '{' },
    { code: '  "version": "v2.0",' },
    { code: '  "motor_coordinator_config": {' },
    { code: '    "api_config": {' },
    { code: '      "coordinator_api_host": "0.0.0.0",' },
    { code: '      "coordinator_api_infer_port": 1025,', comment: '对外 OpenAI 兼容推理入口端口' },
    { code: '      "coordinator_api_mgmt_port": 1026,', comment: '管理/探针/实例注册端口 (/instances/refresh)' },
    { code: '      "coordinator_obs_port": 1027' },
    { code: '    },' },
    { code: '    "inference_workers_config": {' },
    { code: '      "num_workers": 4,', hl: armMode === 'b' ? 'warn' : (armMode === 'c' ? 'good' : ''), comment: armMode === 'b' ? '⚠ 4 个独立进程各算各的 RLS，样本被 4 等分导致 60s 内无法凑满 50 条' : (armMode === 'c' ? '★ 4 Worker 进程通过下方 rls_profile_path 原子共享校准参数' : 'Coordinator 推理 Worker 进程数') },
    { code: '      "worker_metaserver_base_port": 12000' },
    { code: '    },' },
    { code: '    "scheduler_config": {' },
    { code: '      "scheduler_type": "kv_cache_affinity",', hl: 'good', comment: '启用 KV 前缀亲和调度器' },
    { code: '      "prefill_scheduler_type": "kv_cache_affinity",', hl: 'good', comment: 'Prefill / Union 均走 KV 前缀路由' },
    { code: '      "decode_scheduler_type": "load_balance",' },
    { code: '      "kv_conductor_config": {' },
    { code: '        "conductor_service": "127.0.0.1",' },
    { code: '        "http_server_port": 13333,', comment: 'Rust kv-conductor 索引服务端口' },
    { code: '        "store_backend": "Memcache",', hl: 'good', comment: '对接 128 GiB MemCache L2 DRAM 共享池' },
    { code: '        "block_size": 128,', comment: '与 vLLM --block-size 128 和 MemCache meta.conf 严格一致' },
    { code: '        "engine_type": "vLLM",' },
    { code: `        "model_path": "${meta.modelPath}",`, hl: 'warn', comment: '本地权重目录（Coordinator 加载 Tokenizer 计算块哈希必需）' },
    { code: '        "pool_endpoint": "tcp://178.27.3.1:5599",', hl: 'good', comment: '订阅 MetaService 池级 ZMQ KV 事件广播' },
    { code: '        "npu_endpoint": "tcp://*:5557",' },
    { code: '        "replay_endpoint": "tcp://*:6667",' },
    { code: '        "re_register_interval_sec": 30,' },
    { code: '        "global_hit": true', hl: 'good', comment: '开启跨机共享池全局命中查询（配合 L2 P/D/U 修复后达 100% 命中）' },
    { code: '      },' },
    { code: '      "kv_affinity": {' },
  ];

  if (armMode === 'a') {
    lines.push(
      { code: '        "mode": "unified",', hl: 'bad', comment: '❌ 老算法：无量纲经验加权，把“排队 token”和“未命中 token”直接相加，算不清真实毫秒！' },
      { code: '        "load_weight": 1.0,', hl: 'bad', comment: '❌ 经验负载权重：排一点队就容易把请求甩去冷卡拉 L2，或在 MoE/Dense 上让 4 卡吃白饭' },
      { code: '        "overlap_credit": 1.0,' },
      { code: '        "prefill_load_scale": 1.0,' },
      { code: '        "w_npu": 1.0,', comment: '本地 HBM 命中折算系数' },
      { code: '        "w_cpu": 0.7,', hl: 'warn', comment: '⚠ 拍脑袋写的 0.7：不区分 MLA (3.8MB) 和 Dense (40MB)，也不知道 host_tcp 拉 L2 要多久' },
      { code: '        "w_disk": 0.0,' },
      { code: '        "w_cpu_remote": 0.5,', hl: 'warn', comment: '⚠ 远端池固定权重 0.5：无法识别跨机带宽倒挂 (η < 0)' },
      { code: '        "w_disk_remote": 0.0' },
    );
  } else if (armMode === 'b') {
    lines.push(
      { code: '        "mode": "ttft_clock",', hl: 'good', comment: '✅ 开启 D11 双虚拟时钟物理 TTFT 预测（算力时钟 + IO 时钟，单位统一毫秒）' },
      { code: '        "load_weight": 1.0,' },
      { code: '        "overlap_credit": 1.0,' },
      { code: '        "prefill_load_scale": 1.0,' },
      { code: '        "w_npu": 1.0,' },
      { code: '        "w_cpu": 0.7,' },
      { code: '        "w_disk": 0.0,' },
      { code: '        "w_cpu_remote": 0.5,' },
      { code: '        "w_disk_remote": 0.0,' },
      { code: `        "transfer_mode": "${meta.xfer}",`, hl: 'warn', comment: meta.xferCmt },
      { code: `        "block_bytes_mb": ${meta.blockMb},`, hl: 'warn', comment: meta.blockCmt },
      { code: '        "tie_epsilon_ms": 10.0,', comment: '误差带随机打散（10ms 内并列卡随机选，防止抖动）' },
      { code: '        "recompute_penalty_lambda_max": 1.5,', hl: 'warn', comment: '⚠ 裸版未配硬件先验与快收敛参数：默认按 A3/950 (alpha1=0.012, bw=24GB/s) 盲飞！' },
      { code: '        "load_high_watermark": 0.75,' },
      { code: '        "kv_usage_high_watermark": 0.92,' },
      { code: '        "enable_online_rls": true,', hl: 'bad', comment: '❌ 坑点：默认 rls_min_samples=50 + 30s 刷新 + 4 Worker 独立计数 → 60s 内 sample_count 始终 0！' },
      { code: '        "enable_partial_cache_bypass": false', hl: 'bad', comment: '❌ 坑点：关闭了 D-N05 慢速 L2 绕过门控，低速 host_tcp 下无法自动 BYPASS_L2' },
    );
  } else {
    lines.push(
      { code: '        "mode": "ttft_clock",', hl: 'good', comment: '★ D11 v2 连续批处理双虚拟时钟（推进时钟仅计真实 token 算力占用，不再串行叠加 alpha0！）' },
      { code: '        "load_weight": 1.0,' },
      { code: '        "overlap_credit": 1.0,' },
      { code: '        "prefill_load_scale": 1.0,' },
      { code: '        "w_npu": 1.0,' },
      { code: '        "w_cpu": 0.7,' },
      { code: '        "w_disk": 0.0,' },
      { code: '        "w_cpu_remote": 0.5,' },
      { code: '        "w_disk_remote": 0.0,' },
      { code: `        "transfer_mode": "${meta.xfer}",`, hl: 'good', comment: meta.xferCmt },
      { code: `        "block_bytes_mb": ${meta.blockMb},`, hl: 'warn', comment: meta.blockCmt },
      { code: '        "tie_epsilon_ms": 12.0,', comment: '12ms 物理误差带内随机均摊，精准打出 8/8/9/7 分布' },
      { code: '        "recompute_penalty_lambda_max": 0.9,', hl: 'good', comment: '★ 平衡保护热卡与唤醒空闲卡的浪涌重算惩罚系数' },
      { code: '        "recompute_penalty_load_low": 0.35,', comment: '集群平均排队低于 35% 时零惩罚，自由择优' },
      { code: '        "load_high_watermark": 0.75,' },
      { code: '        "cluster_load_queue_ref_ms": 800.0,', hl: 'warn', comment: '★ 适配 910B3 真实毫秒尺度（旧版 400ms 偏低会过早触发满额惩罚）' },
      { code: '        "kv_usage_high_watermark": 0.92,', comment: '单卡 KV 显存超 92% 触发指数防爆惩罚' },
      { code: '        "enable_online_rls": true,', hl: 'good', comment: '★ 开启 C-N02 在线自校准' },
      { code: '        "enable_partial_cache_bypass": true,', hl: 'good', comment: '★ 开启 D-N05 BW_crit 门控：当拉 L2 耗时 > 增量重算 (η < 0) 时自动绕过慢速外存' },
      { code: '        "rls_forgetting_factor": 0.92,', hl: 'good', comment: '★ 快遗忘因子 0.92（旧版 0.98 太慢），流量/模型变化秒级跟上' },
      { code: '        "rls_min_samples": 4,', hl: 'good', comment: '★ 门槛由 50 降至 4 条，彻底告别冷启动 60s 盲飞（MAE 狂降 5.3~8×）' },
      { code: '        "rls_huber_delta_ms": 350.0,', comment: '适配 910B3 真实首字尺度，既抗抖动又不把真残差压扁' },
      { code: '        "rls_update_interval_sec": 0.5,', hl: 'good', comment: '★ 0.5 秒高频刷盘同步（旧版 30s）' },
      { code: '        "rls_update_batch_size": 1,', hl: 'good', comment: '★ 逐条首字回调即时更新 RLS（旧版 200 条才触发！）' },
      { code: '        "rls_mae_fallback_threshold_ms": 500.0,', comment: '异常退化熔断回退先验阈值' },
      { code: '        "rls_max_sample_ttft_ms": 4500.0,', comment: '过滤极端首跑 JIT 编译尖刺 (>4.5s)，防止毒化稳态斜率' },
      { code: `        "rls_profile_path": "${meta.rlsPath}",`, hl: 'good', comment: '★ 核心：Boot 启动探针写初值 + 4 Worker 跨进程原子共享实时收敛参数（重启秒继承）' },
      { code: '        "hardware_type": "ascend_910b",', hl: 'warn', comment: '指定真实芯片桶 ascend_910b（避免落回 A3/950 默认先验）' },
      { code: '        "max_node_inflight_soft_cap": 10,', hl: 'good', comment: '★ N06 抗羊群单卡软上限：16 并发不误踢热卡，100 并发稳防雪崩' },
      { code: '        "max_node_soft_cap_penalty_ms": 220.0', comment: '超软上限每多 1 条加 220ms 排队附加罚分，平滑唤醒空闲卡' },
    );
  }

  lines.push(
    { code: '      }' },
    { code: '    },' },
    { code: '    "render_config": {' },
    { code: '      "enable": false' },
    { code: '    }' },
    { code: '  }' },
    { code: '}' },
  );
  return lines;
}
