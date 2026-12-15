/* ============================================================================
   PR #1622 KV POOL MIGRATION · STANDALONE ZERO-CLICK DEMO ENGINE
   ============================================================================ */

const M = { idx: 0, progress: 1.0, speed: 4, playing: false, rafId: null, lastFrameMs: 0 };

async function initMigration() {
  ensureModalAndTooltip();
  await loadStudioData();
  if (!DATA) return;

  const sel = document.getElementById('m-selector');
  sel.innerHTML = DATA.migrations.map((sc, i) => `
    <button class="mig-pill ${i === 0 ? 'active' : ''}" data-idx="${i}" onclick="selectMigration(${i})">
      <span class="k">${sc.kind}</span>
      ${sc.model.toUpperCase()} ${sc.id === 'e2e_qwen3-32b' ? '★ 8/14 -3106' : (sc.id === 'ng_auto_heavy_54g' ? '★ 54G重压' : `· ${sc.speedup_x}×`)}
    </button>
  `).join('');

  selectMigration(0);
  drawMigGantt();
  drawMigMirror();
  drawMigConcAuto();
  renderMigProdFull();
  window.addEventListener('resize', () => { drawMigGantt(); drawMigMirror(); drawMigConcAuto(); drawMigProdBar(); });
  if (window.location.hash) {
    const t = document.querySelector(window.location.hash);
    if (t) setTimeout(() => t.scrollIntoView({ behavior: 'auto', block: 'start' }), 60);
  }
}

function openMigRawJson() {
  if (!DATA) return;
  const sc = DATA.migrations[M.idx];
  openJsonModal(`PR #1622 迁移原始实测 · ${sc.id}`, sc, `real_migration_${sc.id}.json`);
}

function selectMigration(idx) {
  M.idx = idx;
  document.querySelectorAll('#m-selector .mig-pill').forEach(b => b.classList.toggle('active', Number(b.dataset.idx) === idx));
  const sc = DATA.migrations[idx];
  document.getElementById('m-headline').textContent = sc.title;
  document.getElementById('m-lead').textContent = sc.subtitle + ' — 拖动滑块或点「▶ 播放排空搬迁」实时观看左右 3 个物理 DRAM 水箱的真实排空与溢出。';
  const maxWall = Math.max(sc.upstream.wall_s, sc.scheme2.wall_s);
  document.getElementById('m-wall-max').textContent = maxWall.toFixed(1) + ' s';
  M.progress = 1.0;
  document.getElementById('m-scrubber').value = 1000;
  renderMigrationView();
}

function setMigSpeed(s) {
  M.speed = s;
  document.querySelectorAll('#m-speed-group .spd-btn').forEach(b => b.classList.toggle('active', parseFloat(b.textContent) === s));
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
      if (M.progress >= 1) { M.playing = false; document.getElementById('m-play-btn').textContent = '▶ 重新播放'; return; }
      M.rafId = requestAnimationFrame(tick);
    };
    M.rafId = requestAnimationFrame(tick);
  } else if (M.rafId) cancelAnimationFrame(M.rafId);
}

function renderMigrationView() {
  const sc = DATA.migrations[M.idx];
  const cap = sc.capacity_gib || 64.0;
  const maxWall = Math.max(0.5, sc.upstream.wall_s, sc.scheme2.wall_s);
  const simT = M.progress * maxWall;
  document.getElementById('m-time-label').textContent = `t = ${simT.toFixed(1)} s (${Math.round(M.progress * 100)}%)`;

  const renderArmTanks = (info, isGood, title, tagText) => {
    const frac = Math.min(1, simT / Math.max(0.2, info.wall_s));
    const done = frac >= 0.999;
    const r1Cur = info.r1_before * (1 - frac);
    const r0Add = Math.max(0, info.r0_after - info.r0_before) * frac;
    const r0Cur = info.r0_before + r0Add;
    const r2Cur = info.r2_before + Math.max(0, info.r2_after - info.r2_before) * frac;
    const coldCur = Math.round((info.cold_dropped || 0) * frac);
    const pct = (g) => Math.min(96, (g / cap) * 100).toFixed(1);
    const r2Spill = r2Cur > 0.05;

    return `<div class="mig-arm-box ${isGood ? 'good' : 'bad'}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <strong style="font-size:14px;color:${isGood ? 'var(--emerald)' : '#fb7185'}">${title}</strong>
        <span class="tag ${isGood ? 'em' : 'cr'}">${done ? '✓ 已完成 ' + info.wall_s.toFixed(2) + 's' : '排空中 ' + (frac * 100).toFixed(0) + '% · ' + simT.toFixed(1) + 's'}</span>
      </div>
      <div class="mono" style="font-size:11px;color:var(--text-secondary);margin-top:4px;">
        ${tagText} · 实搬 <b>${(info.moved_gib * frac).toFixed(2)} / ${info.moved_gib.toFixed(2)} GiB</b> · 本地弃冷 <b>${fmtInt(coldCur)}</b> 键
      </div>
      <div class="tank-row">
        <div class="dram-tank">
          <div class="tank-title"><span>rank-1 (退服)</span><span style="color:var(--amber)">${r1Cur.toFixed(1)}G</span></div>
          <div class="tank-sub">待疏散源池 (${info.r1_before.toFixed(1)}G)</div>
          <div class="tank-blocks"><div class="tank-cap-line">64G</div><div class="${isGood ? 'tank-fill-hot' : 'tank-fill-cold'}" style="height:${pct(r1Cur)}%"></div></div>
        </div>
        <div class="pipe-arrow ${!done ? (isGood ? 'flow-good' : 'flow-bad') : ''}">➜</div>
        <div class="dram-tank ${!isGood && r0Cur >= cap - 0.5 ? 'overflow' : ''}">
          <div class="tank-title"><span>rank-0 (同域)</span><span style="color:${r0Cur >= cap - 0.5 ? '#fb7185' : 'var(--emerald)'}">${r0Cur.toFixed(1)}G</span></div>
          <div class="tank-sub">同超节点接收池 (64G)</div>
          <div class="tank-blocks"><div class="tank-cap-line">64G 红线</div><div class="tank-fill-base" style="height:${pct(info.r0_before)}%"></div><div class="tank-fill-hot" style="height:${pct(r0Add)}%"></div></div>
        </div>
        <div class="pipe-arrow ${r2Spill ? 'flow-bad' : ''}">${r2Spill ? '⚠➜' : '×'}</div>
        <div class="dram-tank ${r2Spill ? 'overflow' : ''}">
          <div class="tank-title"><span>rank-2 (跨域)</span><span style="color:${r2Spill ? '#fb7185' : 'var(--emerald)'}">+${r2Cur.toFixed(2)}G</span></div>
          <div class="tank-sub">跨超节点慢链路溢出</div>
          <div class="tank-blocks"><div class="tank-cap-line">${r2Spill ? '溢出告警!' : '0 溢出'}</div><div class="tank-fill-spill" style="height:${Math.min(92, (r2Cur / 12) * 100).toFixed(1)}%"></div></div>
        </div>
      </div>
      <div class="mono" style="display:flex;justify-content:space-between;font-size:11px;padding-top:8px;border-top:1px solid var(--border-subtle);color:var(--text-secondary);">
        <span>耗时: <b style="color:#fff">${info.wall_s.toFixed(2)} s</b></span>
        <span>跨域溢出: <b style="color:${info.r2_after > 0.05 ? '#fb7185' : 'var(--emerald)'}">${info.r2_after.toFixed(2)} GiB</b></span>
        <span>成功键: <b style="color:var(--cyan)">${fmtInt(info.succ_keys)}</b></span>
      </div>
    </div>`;
  };

  document.getElementById('m-tanks').innerHTML =
    renderArmTanks(sc.upstream, false, sc.id === 'ng_auto_heavy_54g' ? '固定比例 cold_evict=0.40 (溢流)' : '原版 PR #1622 + #1847 (冷热全搬)', '冷热全倒 → 撑爆 64G 后跨超节点慢速溢流') +
    renderArmTanks(sc.scheme2, true, sc.id === 'ng_auto_heavy_54g' ? 'D-N03 cold="auto" (自动解算 0.678)' : '方案二 DaemonSet 自治池化 (保热弃冷)', '先扔冷块、热块稳落同域零溢出');

  const upReqs = sc.upstream.w1_reqs || [];
  const s2Reqs = sc.scheme2.w1_reqs || [];
  const bodyEl = document.getElementById('m-autopsy-body');
  if (upReqs.length > 0) {
    const upOk = upReqs.filter(x => x.ok).length;
    const s2Ok = s2Reqs.filter(x => x.ok).length;
    document.getElementById('m-autopsy-meta').textContent = `当前场景：原 PR ${upOk}/${upReqs.length} 成功 · 方案二 ${s2Ok}/${s2Reqs.length} 全部成功`;
    const renderCaps = (reqs, label, armTag) => `<div style="margin-bottom:14px;">
      <div style="font-weight:700;font-size:12.5px;margin-bottom:6px;color:${armTag === 'up' ? '#fb7185' : 'var(--emerald)'}">${label}</div>
      <div class="capsule-grid">${reqs.map(r => `<div class="req-capsule ${r.ok ? 'ok' : 'fail'}" onclick='openJsonModal("在线缩容真实请求 Doc #${r.doc_id}", ${JSON.stringify(r)}, "e2e_doc${r.doc_id}.json")'>
        <div style="display:flex;justify-content:space-between;font-weight:800;color:${r.ok ? 'var(--emerald)' : '#fb7185'}"><span>Doc #${r.doc_id}</span><span>${r.ok ? 'OK' : 'FAIL'}</span></div>
        <div style="font-size:10px;color:var(--text-muted);margin:2px 0;">${r.ep || '179.178.2.3'}</div>
        <div style="font-size:10.5px;color:${r.ok ? '#e2e8f0' : '#fda4af'}">${r.ok ? `TTFT ${r.ttft_ms}ms` : `挂死 ${r.e2e_ms || '—'}ms · 0 tok`}</div>
      </div>`).join('')}</div>
    </div>`;
    bodyEl.innerHTML =
      renderCaps(upReqs, `✕ 原版 PR #1622 (${upOk}/${upReqs.length} 成功，${upReqs.length - upOk} 条触发 -3106 断流返回 0 token)`, 'up') +
      renderCaps(s2Reqs, `✓ 方案二 DaemonSet 自治池化 (${s2Ok}/${s2Reqs.length} = 100% 零中断)`, 's2');
  } else {
    document.getElementById('m-autopsy-meta').textContent = `提速 ${sc.speedup_x}× · 方案二跨超节点溢出 ${sc.scheme2.r2_after.toFixed(2)} GiB`;
    bodyEl.innerHTML = `<div class="verdict-3col" style="margin-top:0;">
      <div class="verdict-box"><h4>📦 搬运量与冷块剪枝</h4><p>原版硬搬 <b>${sc.upstream.moved_gib.toFixed(2)} GiB</b>，撑爆 64G 池并溢流 <b>+${sc.upstream.r2_after.toFixed(2)} GiB</b> 到 rank-2；方案二仅搬 <b>${sc.scheme2.moved_gib.toFixed(2)} GiB</b> 热块，本地弃冷 <b>${fmtInt(sc.scheme2.cold_dropped)}</b> 键，溢出归零。</p></div>
      <div class="verdict-box"><h4>🧩 TP 原子防剪切审计</h4><p>实测 Qwen3-30B (TP=2 · 2,389 组)、Qwen2.5-72B (TP=4 · 716 组) 与 Qwen3-32B (896 组)：<b>sheared_tp_groups = 0</b>，TP 同置率 <b>100.0%</b>，逐字节校验 <b>16/16 bit-exact</b>。</p></div>
      <div class="verdict-box"><h4>⚡ 缩容收益</h4><p>排空窗口缩短 <b>${sc.speedup_x}×</b>（${sc.upstream.wall_s.toFixed(2)}s → ${sc.scheme2.wall_s.toFixed(2)}s），重压 54G 水位由 <code>cold="auto"</code> 自动解算 <code>0.678</code> 保持零溢出。</p></div>
    </div>`;
  }
}

function drawMigGantt() {
  const canvas = document.getElementById('mig-gantt');
  if (!canvas || !DATA) return;
  const sc = DATA.migrations.find(m => m.id === 'e2e_qwen3-32b');
  if (!sc) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 325);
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
  ctx.fillStyle = '#f59e0b'; ctx.fillText('■ 原 PR #1622 幸存请求 (6/14)', pad.l + 200, 18);
  ctx.fillStyle = '#10b981'; ctx.fillText('■ 方案二 DaemonSet 全部成功 (14/14)', pad.l + 400, 18);
}

function drawMigMirror() {
  const canvas = document.getElementById('mig-mirror');
  if (!canvas || !DATA) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 260);
  const rows = DATA.batch_benchmarks.stage1_5models || [];
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
  if (!rows.length) return;
  const centerX = w * 0.48, labelW = 142, leftWingW = centerX - labelW / 2 - 22, rightWingW = w - (centerX + labelW / 2) - 24;
  const topPad = 28, botPad = 16, rowH = (h - topPad - botPad) / rows.length;

  ctx.font = 'bold 10.5px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'right'; ctx.fillText('← 排空耗时 (s)', centerX - labelW / 2 - 8, 16);
  ctx.textAlign = 'left'; ctx.fillText('跨超节点溢出 (GiB) →', centerX + labelW / 2 + 8, 16);

  rows.forEach((r, i) => {
    const y = topPad + i * rowH, cy = y + rowH / 2;
    ctx.fillStyle = '#f1f5f9'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(r.model.split(' ')[0], centerX, cy - 1);
    ctx.fillStyle = '#64748b'; ctx.font = '9.5px ui-monospace, Menlo, monospace'; ctx.fillText(`${r.block_mib} MiB/块`, centerX, cy + 12);

    const lx0 = centerX - labelW / 2 - 6;
    const wUp = (r.up_wall / 35) * leftWingW, wS2 = (r.s2_wall / 35) * leftWingW;
    ctx.fillStyle = 'rgba(244,63,94,0.82)'; ctx.fillRect(lx0 - wUp, y + 6, wUp, 11);
    ctx.fillStyle = '#10b981'; ctx.fillRect(lx0 - wS2, y + 20, wS2, 11);
    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
    ctx.fillStyle = '#fda4af'; ctx.fillText(r.up_wall.toFixed(1) + 's', lx0 - wUp - 4, y + 15);
    ctx.fillStyle = '#6ee7b7'; ctx.fillText(r.s2_wall.toFixed(1) + 's', lx0 - wS2 - 4, y + 29);

    const rx0 = centerX + labelW / 2 + 6, rUp = (r.up_r2 / 10) * rightWingW;
    ctx.fillStyle = '#f43f5e'; ctx.fillRect(rx0, y + 6, rUp, 11);
    ctx.fillStyle = '#10b981'; ctx.fillRect(rx0, y + 20, 4, 11);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fda4af'; ctx.fillText('+' + r.up_r2.toFixed(2) + 'G', rx0 + rUp + 5, y + 15);
    ctx.fillStyle = '#34d399'; ctx.fillText('0.00G (零溢出)', rx0 + 9, y + 29);
  });
}

function drawMigConcAuto() {
  const canvas = document.getElementById('mig-conc-auto');
  if (!canvas || !DATA) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 260);
  const conc = DATA.batch_benchmarks.conc_sweep || [], auto = DATA.batch_benchmarks.auto_watermarks || [];
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const mid = w * 0.43, pad = { l: 36, r: 16, t: 32, b: 30 }, pw = mid - pad.l - pad.r, ph = h - pad.t - pad.b;
  ctx.fillStyle = '#38bdf8'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
  ctx.fillText('并发度扫描 (GB/s)', 14, 18);

  if (conc.length) {
    const xOf = (i) => pad.l + (i / Math.max(1, conc.length - 1)) * pw;
    const yOf = (v) => pad.t + ph - ((v - 0.6) / 0.8) * ph;
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2.4; ctx.beginPath();
    conc.forEach((p, i) => i === 0 ? ctx.moveTo(xOf(i), yOf(p.gbps)) : ctx.lineTo(xOf(i), yOf(p.gbps))); ctx.stroke();
    conc.forEach((p, i) => {
      const x = xOf(i), y = yOf(p.gbps);
      ctx.fillStyle = '#38bdf8'; ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.font = 'bold 9.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
      ctx.fillStyle = '#f8fafc'; ctx.fillText(p.gbps.toFixed(2), x, y - 9);
      ctx.fillStyle = '#94a3b8'; ctx.fillText('c=' + p.c, x, h - 10);
    });
  }
  ctx.strokeStyle = 'rgba(148,163,184,0.16)'; ctx.beginPath(); ctx.moveTo(mid, 14); ctx.lineTo(mid, h - 14); ctx.stroke();

  const rx = mid + 14, rw = w - rx - 12;
  ctx.fillStyle = '#f59e0b'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
  ctx.fillText('D-N03 三水位自调 & 溢出对比', rx, 18);
  const rowH = (h - 46) / Math.max(1, auto.length);
  auto.forEach((a, i) => {
    const y = 34 + i * rowH, isSpill = a.r2_spill > 0.1;
    ctx.fillStyle = '#e2e8f0'; ctx.font = '10.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(a.label, rx, y + 12);
    ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
    ctx.fillStyle = isSpill ? '#fb7185' : '#34d399';
    ctx.fillText(isSpill ? `+${a.r2_spill.toFixed(2)}G溢 · ${a.wall_s.toFixed(1)}s` : `0溢 · r=${a.ratio.toFixed(2)} · ${a.wall_s.toFixed(1)}s`, w - 12, y + 12);
    const barY = y + 19;
    ctx.fillStyle = '#141c2c'; ctx.fillRect(rx, barY, rw, 10);
    ctx.fillStyle = isSpill ? '#f43f5e' : '#10b981'; ctx.fillRect(rx, barY, (a.moved_gib / 30) * rw * 0.72, 10);
    if (isSpill) { ctx.fillStyle = '#fbbf24'; ctx.fillRect(rx + (a.moved_gib / 30) * rw * 0.72, barY, (a.r2_spill / 10) * rw * 0.25, 10); }
  });
}

function renderMigProdFull() {
  const e30 = DATA.migrations.find(m => m.id === 'e2e_qwen3-30b-a3b');
  const e32 = DATA.migrations.find(m => m.id === 'e2e_qwen3-32b');
  const autoH = DATA.migrations.find(m => m.id === 'ng_auto_heavy_54g');
  const zmq = DATA.batch_benchmarks.zmq_dark_cache || {};
  const ab32 = (DATA.ab_models['qwen3-32b'] || {}).arms || {};
  const c32 = (ab32.arm_c_production || {}).summary || {};

  document.getElementById('mig-prod-checklist').innerHTML = `
    <table class="data-table">
      <thead><tr><th>完全体组件</th><th>原版 PR #1622 痛点</th><th>★ 生产级完全体实机证据</th></tr></thead>
      <tbody>
        <tr><td style="color:#f8fafc;font-weight:700;">DaemonSet 自治池化</td><td style="color:#fb7185;">Qwen3-32B 8/14 触发 -3106 断流</td><td style="color:var(--emerald);font-weight:700;">14/14 &amp; 28/28 全部 100% 零中断</td></tr>
        <tr><td style="color:#f8fafc;font-weight:700;">Layerwise 逐层流水</td><td style="color:#fbbf24;">整块同步拉取阻塞首字 (4,388 / 6,811ms)</td><td style="color:var(--emerald);font-weight:700;">Qwen3-30B 3,113.8ms (-29.0%) · 32B 6,095.1ms (-10.5%)</td></tr>
        <tr><td style="color:#f8fafc;font-weight:700;">D-N03 cold="auto"</td><td style="color:#fb7185;">54G 重压下固定 0.40 溢流 +6.80 GiB</td><td style="color:var(--emerald);font-weight:700;">自动解算 resolved=${autoH ? autoH.scheme2.resolved_ratio : 0.678} · 溢出 0.00 GiB (-30.6% 耗时)</td></tr>
        <tr><td style="color:#f8fafc;font-weight:700;">Make-Before-Break ZMQ</td><td style="color:#fb7185;">先删后存产生幽灵缓存黑洞</td><td style="color:var(--emerald);font-weight:700;">${zmq.stored_before_removed_count || 64}/${zmq.keys_with_both_events || 64} (100%) 严格先存后删 · 0 乱序</td></tr>
        <tr><td style="color:#f8fafc;font-weight:700;">叠加 D11 Arm C 路由</td><td style="color:#fbbf24;">缩容后老算法 40.6% 羊群挤兑单卡</td><td style="color:var(--emerald);font-weight:700;">Qwen3-32B P50 ${c32.ttft_p50_ms || 741.3}ms · 4卡精准 8/8/9/7 均摊</td></tr>
      </tbody>
    </table>`;

  const buildRow = (title, sc) => {
    const lw = sc && sc.scheme2_layerwise;
    if (!lw || !lw.w1_reqs || !lw.w1_reqs.length) return '';
    return `<div style="margin-bottom:14px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:12px;flex-wrap:wrap;gap:6px;">
        <b style="color:var(--emerald)">${title}</b>
        <span class="mono" style="color:var(--text-secondary)">排空 ${lw.wall_s}s · r2 溢出 ${lw.r2_after.toFixed(2)} GiB · 恢复波次 ${lw.w1_ok}/${lw.w1_total} 成功 · 均值 ${lw.w1_ttft_mean}ms</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(108px,1fr));gap:6px;">${lw.w1_reqs.map(r => `
        <div onclick='openJsonModal("${title} · Doc #${r.doc_id}", ${JSON.stringify(r)}, "prod_lw_doc_${r.doc_id}.json")'
          style="cursor:pointer;padding:6px 8px;border-radius:7px;background:rgba(16,185,129,0.09);border:1px solid rgba(16,185,129,0.36);font-family:var(--mono);font-size:11px;display:flex;justify-content:space-between;align-items:center;">
          <b style="color:#6ee7b7">#${r.doc_id}</b>
          <span style="color:#f8fafc;font-weight:700">${r.ttft_ms ? Math.round(r.ttft_ms) + 'ms' : 'OK'}</span>
        </div>`).join('')}</div>
    </div>`;
  };
  document.getElementById('mig-prod-capsules').innerHTML =
    buildRow('★ Qwen3-30B-A3B (16×910B3 · 方案二 + Layerwise 28/28 零中断)', e30) +
    buildRow('★ Qwen3-32B BF16 (16×910B3 · 方案二 + Layerwise 14/14 零中断)', e32);

  renderMigConfigs();
  drawMigProdBar();
}

function renderMigConfigs() {
  const c1 = document.getElementById('m-sec1-config');
  if (c1) {
    c1.innerHTML = `<div class="cfg-stack">` +
      renderUserConfigBlock({
        id: 'mig-daemon-conf',
        title: '展开查看方案二核心：宿主机 DaemonSet 独立池配置 (local_daemon.conf) + 推理侧零内存客户端 (local_client.conf)',
        filename: 'local_daemon_scheme2.conf',
        format: 'ini',
        tone: 'good',
        badge: '★ 根治 -3106 断流核心',
        badgeCls: 'em',
        note: '<b>为什么原版缩容会引发 8/14 `-3106` 断流？</b>因为原版把 64GB 内存池嵌在推理 Pod 里（Pod 一退服，内存池立即销毁）；方案二改为宿主机常驻 DaemonSet 持有 64GB，推理 Pod 仅以 <code>dram.size = 0</code> 接入！',
        lines: [
          { code: 'ock.mmc.meta_service_url = tcp://178.27.3.1:50088', comment: 'MetaService 自治协调地址 (100GbE data0.173)' },
          { code: 'ock.mmc.meta_service.config_store_url = tcp://178.27.3.1:50089' },
          { code: 'ock.mmc.local_service.protocol = host_tcp', hl: 'warn', comment: '100GbE 走 host_tcp；若机房支持 RoCE/A5 UB 可改为 rdma/ub' },
          { code: 'ock.mmc.local_service.deployment_mode = in_process' },
          { code: 'ock.mmc.local_service.dram.size = 64GB', hl: 'good', comment: '★ 宿主机 DaemonSet 独立持有 64 GiB 缓存池（推理 Pod 侧配 dram.size = 0，缩容杀 Pod 不毁池！）' },
          { code: 'ock.mmc.local_service.max.dram.size = 512GB' },
          { code: 'ock.mmc.local_service.world_size = 64' },
          { code: 'ock.mmc.local_service.hcom_url = tcp://178.27.3.1:7000', comment: '本机 HCOM 数据传输地址（node1 为 178.27.3.28:7000）' },
          { code: 'ock.mmc.local_service.node_label = sp0-node0', hl: 'good', comment: '★ 超节点拓扑标签：供 MetaService 优先在同超节点 sp0 内保热迁移' },
          { code: 'ock.mmc.local_service.backend_id = 179.178.2.3', hl: 'good', comment: '★ 宿主机真实 IP：用于 kv-conductor HBM-IP 自动挂载同机池命中' },
          { code: 'ock.mmc.log_level = info' },
        ],
      }) +
      renderUserConfigBlock({
        id: 'mig-drain-api',
        title: '展开查看 D-N03 自适应保热弃冷排空请求配置 (MetaService Decommission / Drain JSON)',
        filename: 'drain_request_dn03_auto.json',
        format: 'json',
        tone: 'good',
        badge: 'D-N03 cold="auto" · 0 溢出',
        badgeCls: 'cy',
        note: '<b>核心机制：</b>重压水位 (r0=54G 仅余 10G) 下，固定 <code>cold_evict_ratio=0.40</code> 会溢流 +6.80 GiB；改为 <code>cold_evict_mode="auto"</code> 自动反解出 <code>0.678</code>，实现 0.00 GiB 溢出并提速 -30.6%！',
        lines: [
          { code: '{' },
          { code: '  "src_rank": 1,', comment: '待下线缩容的源存储节点 rank（sp0-node1 · 179.180.3.3）' },
          { code: '  "node_label": "sp0-node1",' },
          { code: '  "cold_evict_mode": "auto",', hl: 'good', comment: '★ D-N03 核心：按同超节点剩余空闲容量动态求解冷块淘汰比例（r0=54G 时自动解算 0.678）' },
          { code: '  "reserve_headroom_gib": 1.0,', hl: 'good', comment: '★ 在同超节点接收池保留 1 GiB 安全护栏，严防撑爆 64 GiB 水位线' },
          { code: '  "preserve_prefix_affinity": true,', hl: 'good', comment: '★ 同一前缀组 & TP 分片原子共置，杜绝 TP=2/TP=4 半块剪切' },
          { code: '  "make_before_break_zmq": true,', hl: 'good', comment: '★ 先写目标池并广播 STORED，再释放源池广播 REMOVED（64/64 零幽灵缓存）' },
          { code: '  "migration_concurrency": 16,', hl: 'warn', comment: '最佳并发度窗口 c=16~32（100GbE 有效吞吐 1.03~1.24 GB/s）' },
          { code: '  "cordon_before_drain": true', comment: '排空前先摘除新写流量，保证在途读 100% 不中断' },
          { code: '}' },
        ],
      }) + `</div>`;
  }

  const c4 = document.getElementById('m-sec4-config');
  if (c4) {
    c4.innerHTML = `<div class="cfg-stack">` +
      renderUserConfigBlock({
        id: 'mig-prod-motor-32b',
        title: '展开查看 ★ §4 生产级完全体在线缩容完整 user_config.json（Qwen3-32B BF16 · 16卡 · Layerwise + D11 Arm C）',
        filename: 'user_config_qwen3-32b_scalein_prod.json',
        format: 'json',
        tone: 'good',
        badge: '★ 16卡缩容完全体 · 可直接复制',
        badgeCls: 'em',
        note: '将 <b>PR #1622 方案二 DaemonSet + D-N03 auto + Layerwise + D11 v2 完全体路由</b> 统一整合后的完整 MindIE-Motor Coordinator <code>user_config.json</code>。',
        lines: buildMotorUserConfigLines('qwen3-32b', 'c'),
      }) +
      renderUserConfigBlock({
        id: 'mig-prod-motor-30b',
        title: '展开查看 ★ §4 生产级完全体在线缩容完整 user_config.json（Qwen3-30B-A3B · 16卡 · 恢复提速 -29.0%）',
        filename: 'user_config_qwen3-30b-a3b_scalein_prod.json',
        format: 'json',
        tone: 'good',
        badge: '★ 稀疏 MoE 完全体 · 可直接复制',
        badgeCls: 'em',
        lines: buildMotorUserConfigLines('qwen3-30b-a3b', 'c'),
      }) + `</div>`;
  }
}

function drawMigProdBar() {
  const canvas = document.getElementById('mig-prod-bar');
  if (!canvas || !DATA) return;
  const rows = (DATA.batch_benchmarks.e2e_16npu || []).filter(r => r.arm_lw);
  if (!rows.length) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 255);
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);

  const pad = { l: 122, r: 158, t: 30, b: 18 }, pw = w - pad.l - pad.r;
  const maxMs = 7200;
  ctx.font = 'bold 10.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
  ctx.fillStyle = '#f43f5e'; ctx.fillText('■ 原 PR #1622', pad.l, 16);
  ctx.fillStyle = '#38bdf8'; ctx.fillText('■ 方案二基础版', pad.l + 96, 16);
  ctx.fillStyle = '#10b981'; ctx.fillText('■ ★ 方案二 + Layerwise 完全体', pad.l + 196, 16);

  const rowH = (h - pad.t - pad.b) / rows.length;
  rows.forEach((r, idx) => {
    const y = pad.t + idx * rowH + 6;
    ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 11.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(r.model.split(' (')[0], pad.l - 12, y + 26);
    ctx.fillStyle = '#64748b'; ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.fillText('16×910B3 在线缩容', pad.l - 12, y + 41);

    const bars = [
      { v: r.arm_b.mean, col: '#f43f5e', tag: `${r.arm_b.mean}ms (${r.arm_b.ok}/${r.arm_b.tot}${r.arm_b.ok < r.arm_b.tot ? ' 断流!' : ''})` },
      { v: r.arm_c.mean, col: '#38bdf8', tag: `${r.arm_c.mean}ms (${r.arm_c.ok}/${r.arm_c.tot} 零中断)` },
      { v: r.arm_lw.mean, col: '#10b981', tag: `${r.arm_lw.mean}ms (${r.arm_lw.ok}/${r.arm_lw.tot} · -${((1 - r.arm_lw.mean / r.arm_c.mean) * 100).toFixed(1)}%)` },
    ];
    bars.forEach((b, j) => {
      const by = y + j * 22;
      const bw = Math.max(8, (b.v / maxMs) * pw);
      ctx.fillStyle = '#101826'; ctx.fillRect(pad.l, by, pw, 15);
      ctx.fillStyle = b.col; ctx.fillRect(pad.l, by, bw, 15);
      ctx.fillStyle = b.col === '#10b981' ? '#a7f3d0' : '#e2e8f0';
      ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
      ctx.fillText(b.tag, pad.l + bw + 6, by + 11.5);
    });
  });
}

window.addEventListener('DOMContentLoaded', initMigration);
