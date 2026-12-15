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
