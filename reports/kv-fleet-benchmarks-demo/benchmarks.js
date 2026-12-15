/* ============================================================================
   12–40 NPU FLEET BENCHMARK WALL & 2U PHYSICAL BLADE COCKPIT ENGINE
   ============================================================================ */

const LIVE = { mirrorRunning: false, mirrorTimer: null, mirrorT: 27000, sse: null, recording: false, consoleLines: [] };

async function initBenchmarks() {
  ensureModalAndTooltip();
  await loadStudioData();
  if (!DATA) return;

  if (HAS_LOCAL_API) {
    document.getElementById('live-rec-btn').style.display = 'inline-flex';
    document.getElementById('live-env-pill').innerHTML = '<span class="dot"></span> 本地实时 SSE :8795 · 179.178.2.3 &amp; 179.180.3.3';
  }

  drawDumbbell();
  renderBenchE2EMatrix();
  renderBenchTable();
  renderBenchProdFull();
  renderLiveStaticPreview();
  window.addEventListener('resize', () => { drawDumbbell(); drawBenchProd3Model(); });
  if (window.location.hash) {
    const t = document.querySelector(window.location.hash);
    if (t) setTimeout(() => t.scrollIntoView({ behavior: 'auto', block: 'start' }), 60);
  }
}

function openBenchRawJson() {
  if (!DATA) return;
  openJsonModal('12–40 卡大集群多模型实测原始数据', DATA.batch_benchmarks, 'real_fleet_benchmarks.json');
}

function drawDumbbell() {
  const canvas = document.getElementById('bench-dumbbell');
  if (!canvas || !DATA) return;
  const { ctx, w, h } = setupHiDpiCanvas(canvas, 260);
  const rows = DATA.batch_benchmarks.large_fleets || [];
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
  if (!rows.length) return;

  const pad = { l: 174, r: 108, t: 24, b: 30 }, pw = w - pad.l - pad.r;
  const minLog = Math.log10(600), maxLog = Math.log10(80000);
  const xOf = (ms) => pad.l + ((Math.log10(Math.max(600, ms)) - minLog) / (maxLog - minLog)) * pw;

  ctx.font = '10px ui-monospace, Menlo, monospace';
  [1000, 3000, 10000, 30000, 60000].forEach(ms => {
    const x = xOf(ms);
    ctx.strokeStyle = 'rgba(148,163,184,0.1)'; ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'center'; ctx.fillText((ms / 1000) + 's', x, h - 10);
  });

  const rowH = (h - pad.t - pad.b) / rows.length;
  rows.forEach((r, i) => {
    const y = pad.t + i * rowH + rowH / 2;
    const xBase = xOf(r.base.warm_mean), xOpt = xOf(r.kva.warm_mean);
    const ratio = r.base.warm_mean / Math.max(1, r.kva.warm_mean);
    const pct = ((1 - r.kva.warm_mean / Math.max(1, r.base.warm_mean)) * 100).toFixed(1);
    const parts = r.label.split(' · ');

    ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(parts[0] || r.label, pad.l - 12, y - 1);
    ctx.fillStyle = '#64748b'; ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.fillText(parts[1] || '', pad.l - 12, y + 12);

    const grad = ctx.createLinearGradient(xOpt, y, xBase, y);
    grad.addColorStop(0, '#10b981'); grad.addColorStop(1, '#f43f5e');
    ctx.strokeStyle = grad; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(xBase, y); ctx.lineTo(xOpt, y); ctx.stroke();

    ctx.fillStyle = '#f43f5e'; ctx.beginPath(); ctx.arc(xBase, y, 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
    ctx.fillStyle = '#fda4af'; ctx.fillText((r.base.warm_mean / 1000).toFixed(1) + 's', xBase, y - 9);

    ctx.fillStyle = '#10b981'; ctx.beginPath(); ctx.arc(xOpt, y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#6ee7b7'; ctx.fillText((r.kva.warm_mean / 1000).toFixed(2) + 's', xOpt, y + 17);

    ctx.fillStyle = '#10b981'; ctx.font = 'bold 11px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
    ctx.fillText(`-${pct}% (${ratio.toFixed(1)}×)`, w - 8, y + 4);
  });
}

function renderBenchE2EMatrix() {
  const rows = DATA.batch_benchmarks.e2e_16npu || [];
  document.getElementById('bench-e2e-matrix').innerHTML = `
    <table class="data-table">
      <thead><tr><th>模型 (16×910B3 在线缩容)</th><th>无迁移</th><th>原 PR #1622</th><th>方案二</th><th>方案二 + Layerwise</th></tr></thead>
      <tbody>${rows.map(r => {
        const fc = (c, hi) => {
          if (!c) return '<span style="color:var(--text-muted)">—</span>';
          const bad = c.ok < c.tot;
          return `<span style="color:${bad ? '#fb7185' : (hi ? 'var(--emerald)' : '#e2e8f0')};font-weight:${bad || hi ? '700' : '400'}">${c.mean} ms</span>
            <span style="color:${bad ? '#fb7185' : 'var(--text-muted)'};font-size:10px;"> (${c.ok}/${c.tot})</span>`;
        };
        return `<tr><td style="color:#f8fafc;font-weight:700">${r.model}</td><td>${fc(r.arm_a,false)}</td><td>${fc(r.arm_b,false)}</td><td>${fc(r.arm_c,true)}</td><td>${fc(r.arm_lw,true)}</td></tr>`;
      }).join('')}</tbody>
    </table>
    <div style="font-size:11.5px;color:var(--text-secondary);margin-top:10px;line-height:1.6;">
      <b style="color:var(--emerald)">关键实测结论：</b>① Qwen3-32B 原 PR #1622 断流 <b>8/14 (-3106)</b>，方案二 14/14 零中断；② 叠加 <b>Layerwise 逐层流水</b>后 Qwen3-30B-A3B 恢复波次首字再降 <b>-29.0%</b>（4,388 → 3,114 ms）。
    </div>`;
}

function renderBenchTable() {
  const q = (document.getElementById('bench-filter').value || '').trim().toLowerCase();
  const bb = DATA.batch_benchmarks;
  const items = [];
  for (const f of bb.large_fleets || []) {
    items.push({
      cat: '大集群端到端', model: f.label,
      base: `Warm ${f.base.warm_mean}ms / P95 ${f.base.warm_p95}ms`,
      opt: `Warm ${f.kva.warm_mean}ms / P95 ${f.kva.warm_p95}ms`,
      gain: `-${((1 - f.kva.warm_mean / Math.max(1, f.base.warm_mean)) * 100).toFixed(1)}% (${(f.base.warm_mean / Math.max(1, f.kva.warm_mean)).toFixed(1)}×)`,
    });
  }
  for (const s of bb.stage1_5models || []) {
    items.push({
      cat: '192 GiB 排空', model: `${s.model} (${s.block_mib} MiB/块)`,
      base: `${s.up_wall}s · 溢出 +${s.up_r2} GiB`, opt: `${s.s2_wall}s · 溢出 ${s.s2_r2} GiB`,
      gain: `提速 ${(s.up_wall / Math.max(0.1, s.s2_wall)).toFixed(2)}× · 零溢出`,
    });
  }
  for (const [mk, ab] of Object.entries(DATA.ab_models || {})) {
    const sa = ab.arms.arm_a_unified.summary, sb = ab.arms.arm_b_ttft_clock.summary;
    const sc = (ab.arms.arm_c_production || {}).summary;
    items.push({
      cat: 'D11 裸版原型', model: mk,
      base: `P3 P95 ${sa.burst_ttft_p95_ms}ms · 总P95 ${sa.ttft_p95_ms}ms`,
      opt: `P3 P95 ${sb.burst_ttft_p95_ms}ms · 总P95 ${sb.ttft_p95_ms}ms`,
      gain: `总P95 ${((sb.ttft_p95_ms - sa.ttft_p95_ms)/sa.ttft_p95_ms*100).toFixed(1)}% · 单卡上限 ${(sb.burst_max_node_share*100).toFixed(0)}%`,
    });
    if (sc) {
      const rlsC = ab.arms.arm_c_production.rls_series || [];
      const lC = rlsC[rlsC.length - 1] || {};
      items.push({
        cat: '★ 生产完全体 Arm C', model: `${mk} (${(ab.model_cfg || {}).npus_total || 16}卡)`,
        base: `裸版D11突发 ${sb.burst_ttft_p95_ms}ms · 老算法挤兑 ${(sa.burst_max_node_share*100).toFixed(0)}%`,
        opt: `突发 ${sc.burst_ttft_p95_ms}ms · P50 ${sc.ttft_p50_ms}ms · MAE ${lC.window_mae_ms || '—'}ms`,
        gain: `比裸版 ${((sc.burst_ttft_p95_ms - sb.burst_ttft_p95_ms)/sb.burst_ttft_p95_ms*100).toFixed(1)}% · 命中 ${(sc.avg_pred_hit_rate*100).toFixed(1)}% · 均摊 ${(sc.burst_max_node_share*100).toFixed(0)}%`,
      });
    }
  }
  for (const p of bb.l2_pdu_36npu || []) {
    items.push({
      cat: '★ 34–36卡 L2 P/D/U', model: `${p.model} (${p.npus}卡)`,
      base: `CPU ${p.base_cpu_pct}% · L2命中 ${p.base_l2_hit_pct}% · P95 ${p.base_wave_p95_ms}ms`,
      opt: `CPU ${p.fix_cpu_pct}% · 纯L2命中 ${p.fix_pure_l2_pct}% · P95 ${p.fix_wave_p95_ms}ms`,
      gain: `CPU -99.96% · L2 100% 闭环`,
    });
  }
  const filtered = items.filter(it => !q || (it.cat + it.model + it.base + it.opt).toLowerCase().includes(q));
  document.getElementById('bench-audit-table').innerHTML = `
    <thead><tr><th>实验类别</th><th>模型 / 集群规模</th><th>对照组</th><th>优化组</th><th>核心实测结论</th></tr></thead>
    <tbody>${filtered.map(it => `<tr><td><span class="tag vi">${it.cat}</span></td><td style="color:#f8fafc;font-weight:700">${it.model}</td><td>${it.base}</td><td style="color:var(--emerald);font-weight:700">${it.opt}</td><td style="color:var(--cyan);font-weight:700">${it.gain}</td></tr>`).join('')}</tbody>`;
}

// 2U Physical Blade Cockpit
function getLiveMirrorArm() {
  const [mk, ak] = (document.getElementById('live-mirror-src').value || 'deepseek-v2-lite|arm_c_production').split('|');
  const m = DATA.ab_models[mk] || DATA.ab_models['deepseek-v2-lite'];
  return { mk, ak, arm: m.arms[ak] || m.arms.arm_b_ttft_clock };
}

function renderLiveStaticPreview() {
  const { mk, arm } = getLiveMirrorArm();
  const tRef = 28650;
  const f = sampleNpuFrame(arm, tRef) || arm.npu[0];
  renderRackBlades(f ? f.c : [], arm.requests.filter(r => tRef >= r.t0 && tRef <= r.te));
  document.getElementById('live-clock-readout').textContent = `实测快照 t = ${(tRef / 1000).toFixed(2)} s (${mk})`;
  if (!LIVE.consoleLines.length) {
    const recent = arm.requests.filter(r => r.t0 <= tRef && r.t0 >= tRef - 2000).slice(-8);
    for (const r of recent) {
      const ci = reqColorInfo(r), hi = reqHitInfo(r);
      appendLiveLog(ci.isStall ? 'log-tag-err' : 'log-tag-ok', ci.isStall ? '[L2-STALL]' : '[DISPATCH]',
        `req=${r.rid} -> u${instIndexOf(r.sel.id)}(${r.sel.ip}) hit=${hi.pct.toFixed(1)}%(${hi.tier}) hbm=${ci.hbm} l2=${ci.l2} ttft=${r.ttft.toFixed(1)}ms`);
    }
    if (f && f.c) {
      let mx = f.c[0]; for (const c of f.c) if (c.pw > mx.pw) mx = c;
      appendLiveLog('log-tag-npu', '[NPU-SMI]', `peak=${mx.ip} ${mx.in} power=${mx.pw}W aicore=${mx.aic}% hbm=${mx.hm}/${mx.ht}MB temp=${mx.tp}°C`);
    }
  }
}

function renderRackBlades(cards, activeReqs) {
  const hosts = [
    { ip: '179.178.2.3', list: cards.filter(c => (c.ip || c.node_ip) === '179.178.2.3') },
    { ip: '179.180.3.3', list: cards.filter(c => (c.ip || c.node_ip) === '179.180.3.3') },
  ];
  const renderHost = (host, baseIdx) => {
    const totW = host.list.reduce((s, c) => s + (c.pw ?? c.power_w ?? 0), 0);
    const blades = [0, 1, 2, 3].map(slot => {
      const c = host.list[slot] || { aic: 0, hm: 0, ht: 65536, hp: 0, pw: 90, tp: 40 };
      const uIdx = baseIdx + slot;
      const aic = c.aic ?? c.aicore_pct ?? 0, pw = c.pw ?? c.power_w ?? 0, tp = c.tp ?? c.temp_c ?? 0;
      const hm = c.hm ?? c.hbm_used_mb ?? 0, ht = c.ht ?? c.hbm_total_mb ?? 65536, hp = c.hp ?? c.hbm_pct ?? (hm / ht * 100);
      const myReqs = (activeReqs || []).filter(r => instIndexOf(r.sel.id) === uIdx);
      const hasStall = myReqs.some(r => reqColorInfo(r).isStall);
      const stateCls = hasStall ? 'stall' : (pw >= 140 || aic >= 45 ? 'spike' : (myReqs.length > 0 ? 'hot' : ''));
      const ledCls = hasStall ? 'on-cr' : (pw >= 140 || aic >= 45 ? 'on-am' : (myReqs.length > 0 ? 'on-em' : ''));
      const barCol = hasStall ? '#f43f5e' : (aic >= 45 ? '#f59e0b' : '#10b981');
      return `<div class="blade ${stateCls}">
        <div class="blade-slot"><span class="led ${ledCls}"></span><div>
          <div style="font-weight:800;color:#f8fafc;font-size:12.5px;">u${uIdx} <span style="color:var(--text-muted);font-weight:400;font-size:10px;">NPU${slot}</span></div>
          <div style="font-size:10px;color:${myReqs.length ? barCol : 'var(--text-muted)'}">${myReqs.length ? myReqs.length + ' 并发运行' : '待命常驻'}</div>
        </div></div>
        <div class="meter-stack">
          <div class="meter-row"><span style="color:var(--text-muted)">AICore</span><div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, aic)}%;background:${barCol}"></div></div><span style="color:#f8fafc;text-align:right;font-weight:700">${Math.round(aic)}%</span></div>
          <div class="meter-row"><span style="color:var(--text-muted)">HBM</span><div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, hp)}%;background:#38bdf8"></div></div><span style="color:#cbd5e1;text-align:right">${(hm / 1024).toFixed(1)}G</span></div>
          <div class="meter-row"><span style="color:var(--text-muted)">Power</span><div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, (pw / 220) * 100)}%;background:${pw >= 140 ? '#f59e0b' : '#a78bfa'}"></div></div><span style="color:${pw >= 140 ? '#fbbf24' : '#cbd5e1'};text-align:right;font-weight:700">${pw.toFixed(1)}W</span></div>
        </div>
        <div class="blade-sensors">
          <div style="font-weight:800;color:${tp >= 52 ? '#fbbf24' : '#94a3b8'}">${tp.toFixed(0)}°C</div>
          <div style="font-size:10px;color:var(--text-muted)">${fmtInt(hm)} MB</div>
          <div style="font-size:10px;color:${hasStall ? '#fb7185' : 'var(--cyan)'}">${myReqs[0] ? '#' + myReqs[0].idx + ' ' + (myReqs[0].rid || '').slice(-6) : 'idle'}</div>
        </div>
      </div>`;
    }).join('');
    return `<div class="chassis"><div class="chassis-head"><div class="chassis-ip"><span class="led on-em"></span> ${host.ip}</div><span style="font-size:11px;color:var(--amber);font-weight:700">整机功耗 ${totW.toFixed(1)} W</span></div>${blades}</div>`;
  };
  document.getElementById('live-racks').innerHTML = renderHost(hosts[0], 0) + renderHost(hosts[1], 4);
}

function appendLiveLog(cls, tag, msg) {
  LIVE.consoleLines.unshift(`<div class="log-line"><span class="log-ts">${new Date().toTimeString().slice(0, 8)}</span><span class="${cls}">${tag}</span><span class="log-msg">${msg}</span></div>`);
  if (LIVE.consoleLines.length > 60) LIVE.consoleLines.pop();
  document.getElementById('live-console').innerHTML = LIVE.consoleLines.join('');
}

function toggleLiveMirror() {
  if (LIVE.mirrorRunning) {
    LIVE.mirrorRunning = false; clearInterval(LIVE.mirrorTimer);
    document.getElementById('live-sim-btn').textContent = '▶ 用真实实测流驱动刀片机柜';
    document.getElementById('live-status-text').textContent = '已暂停实测录屏流';
    return;
  }
  if (LIVE.sse) { LIVE.sse.close(); LIVE.sse = null; }
  LIVE.mirrorRunning = true;
  const { mk, ak, arm } = getLiveMirrorArm();
  const [s, e] = computePhaseBounds(DATA.ab_models[mk], 'P3');
  LIVE.mirrorT = s; LIVE.consoleLines = [];
  document.getElementById('live-sim-btn').textContent = '⏸ 停止实测流驱动';
  document.getElementById('live-status-text').textContent = `● 实测流运行中 · ${mk} (${ak === 'arm_a_unified' ? '老算法' : (ak === 'arm_c_production' ? '★ 生产完全体' : '裸版 D11')})`;
  LIVE.mirrorTimer = setInterval(() => {
    const prevT = LIVE.mirrorT; LIVE.mirrorT += 280; if (LIVE.mirrorT > e) LIVE.mirrorT = s;
    const f = sampleNpuFrame(arm, LIVE.mirrorT);
    renderRackBlades(f ? f.c : [], arm.requests.filter(r => LIVE.mirrorT >= r.t0 && LIVE.mirrorT <= r.te));
    document.getElementById('live-clock-readout').textContent = `实测录屏时钟 t = ${(LIVE.mirrorT / 1000).toFixed(2)} s`;
    for (const r of arm.requests.filter(r => r.t0 >= prevT && r.t0 < LIVE.mirrorT)) {
      const ci = reqColorInfo(r), hi = reqHitInfo(r);
      appendLiveLog(ci.isStall ? 'log-tag-err' : 'log-tag-ok', ci.isStall ? '[L2-STALL]' : '[DISPATCH]',
        `req=${r.rid} -> u${instIndexOf(r.sel.id)}(${r.sel.ip}) hit=${hi.pct.toFixed(1)}%(${hi.tier}) hbm=${ci.hbm} l2=${ci.l2} ttft=${r.ttft.toFixed(1)}ms`);
    }
  }, 260);
}

function restartLiveMirrorIfRunning() {
  if (LIVE.mirrorRunning) { toggleLiveMirror(); toggleLiveMirror(); }
  else { LIVE.consoleLines = []; renderLiveStaticPreview(); }
}

async function connectRealSse() {
  if (!HAS_LOCAL_API) {
    appendLiveLog('log-tag-err', '[INFO]', '当前为静态 GitHub Pages 环境；请在本地运行 motor-clock-studio/start_studio.sh 访问 http://127.0.0.1:8795/benchmarks.html 开启实时 SSE！');
    return;
  }
  if (LIVE.mirrorRunning) toggleLiveMirror();
  if (LIVE.sse) LIVE.sse.close();
  const headIp = document.getElementById('cfg-head-ip').value.trim();
  const agents = document.getElementById('cfg-agents').value.split(',').map(x => x.trim()).filter(Boolean);
  await fetch('/api/live/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cluster_head_ip: headIp, npu_agents: agents }) });
  document.getElementById('live-status-text').textContent = `● 正在监听实时 SSE (${headIp})`;
  LIVE.sse = new EventSource('/api/live/stream');
  LIVE.sse.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'npu_frame' && msg.cards && msg.cards.length) {
        renderRackBlades(msg.cards, []);
        document.getElementById('live-clock-readout').textContent = `LIVE SSE · ${msg.cards.length} 卡在线`;
      } else if (msg.type !== 'npu_frame') {
        appendLiveLog('log-tag-route', '[LIVE-ROUTE]', JSON.stringify(msg).slice(0, 140));
      }
    } catch (_) {}
  };
}

async function toggleLiveRecord() {
  if (!HAS_LOCAL_API) return;
  if (!LIVE.recording) {
    const j = await (await fetch('/api/live/record/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    LIVE.recording = true; document.getElementById('live-rec-btn').textContent = '⏹ 停止并保存';
    appendLiveLog('log-tag-err', '[REC-START]', `开始录制 -> ${j.record_name}.json`);
  } else {
    const j = await (await fetch('/api/live/record/stop', { method: 'POST' })).json();
    LIVE.recording = false; document.getElementById('live-rec-btn').textContent = '⏺ 开始录制';
    appendLiveLog('log-tag-ok', '[REC-SAVED]', `已归档: ${j.saved_file} (routes=${j.routes}, frames=${j.npu_frames})`);
  }
}

function renderBenchProdFull() {
  const pdu = DATA.batch_benchmarks.l2_pdu_36npu || [];
  const el = document.getElementById('bench-prod-pdu');
  if (el && pdu.length) {
    el.innerHTML = `<table class="data-table">
      <thead><tr><th>模型 (实测卡数)</th><th>修前 CPU / L2</th><th>★ 完全体 CPU / 纯L2</th><th>16并发 P95</th></tr></thead>
      <tbody>${pdu.map(r => `<tr>
        <td style="color:#f8fafc;font-weight:700">${r.model.split(' (')[0]} <span style="color:var(--text-muted);font-size:10px;">(${r.npus}卡)</span></td>
        <td style="color:#fb7185">${r.base_cpu_pct}% / ${r.base_l2_hit_pct}%</td>
        <td style="color:var(--emerald);font-weight:800">${r.fix_cpu_pct}% / ${r.fix_pure_l2_pct}%</td>
        <td style="color:var(--cyan);font-weight:700">${r.base_wave_p95_ms} → ${r.fix_wave_p95_ms}ms</td>
      </tr>`).join('')}</tbody>
    </table>
    <div style="font-size:11.5px;color:var(--text-secondary);margin-top:10px;line-height:1.6;">
      <b style="color:var(--emerald)">34–36 卡实机结论：</b>修复 Rust <code>kv-conductor</code> ZMQ 轮询空转与 P/D/U 全局索引断链后，4 大模型空载 CPU 从 <b>899%~1,699%</b> 暴降至 <b>0.0%~0.7%</b>，跨机纯 L2 命中率全部达 <b>100%</b>，Qwen3-32B 16 并发 P95 再降 <b>-19.9%</b>！
    </div>`;
  }
  drawBenchProd3Model();
  renderBenchConfigs();
}

function renderBenchConfigs() {
  const c1 = document.getElementById('b-sec1-config');
  if (c1) {
    c1.innerHTML = `<div class="cfg-stack">` +
      renderUserConfigBlock({
        id: 'bench-72b-40npu',
        title: '展开查看 40 卡 Qwen2.5-72B BF16 (26.3× 提速) 大集群完整 user_config.json (MemCache)',
        filename: 'user_config_qwen25-72b_40npu_memcache.json',
        format: 'json',
        tone: 'good',
        badge: '40×910B3 · 26.3× 提速',
        badgeCls: 'em',
        lines: [
          { code: '{' },
          { code: '  "version": "v2.0",' },
          { code: '  "motor_coordinator_config": {' },
          { code: '    "api_config": { "coordinator_api_host": "0.0.0.0", "coordinator_api_infer_port": 1025, "coordinator_api_mgmt_port": 1026, "coordinator_obs_port": 1027 },' },
          { code: '    "inference_workers_config": { "num_workers": 8, "worker_metaserver_base_port": 12000 },', comment: '40 卡大集群 10 组 TP=4 实例，开 8 个 Coordinator Worker 支撑高 QPS' },
          { code: '    "scheduler_config": {' },
          { code: '      "scheduler_type": "kv_cache_affinity",', hl: 'good', comment: '★ 40 卡 Qwen2.5-72B Warm TTFT 从 55.8s 压至 2.12s (26.3× 提速) 的核心开关' },
          { code: '      "prefill_scheduler_type": "kv_cache_affinity",' },
          { code: '      "decode_scheduler_type": "load_balance",' },
          { code: '      "kv_conductor_config": {' },
          { code: '        "conductor_service": "127.0.0.1",' },
          { code: '        "http_server_port": 13333,' },
          { code: '        "store_backend": "Memcache",', hl: 'good', comment: '对接 5 节点 320 GiB MemCache 共享池' },
          { code: '        "block_size": 128,' },
          { code: '        "engine_type": "vLLM",' },
          { code: '        "model_path": "/mnt/weight/Qwen2.5-72B-Instruct",', hl: 'warn', comment: '80L Dense · TP=4 · 每卡单块 10.0 MiB' },
          { code: '        "pool_endpoint": "tcp://178.27.3.1:5599",' },
          { code: '        "global_hit": true', hl: 'good', comment: '跨 5 机全局共享池命中' },
          { code: '      },' },
          { code: '      "kv_affinity": {' },
          { code: '        "mode": "ttft_clock",', hl: 'good', comment: '★ 推荐生产完全体 D11 v2 双时钟路由' },
          { code: '        "transfer_mode": "layerwise",', hl: 'good', comment: '80 层大稠密开启逐层异步拉取' },
          { code: '        "block_bytes_mb": 10.0,', hl: 'warn', comment: 'TP=4 每卡单块 10.0 MiB' },
          { code: '        "enable_online_rls": true,' },
          { code: '        "enable_partial_cache_bypass": true,', hl: 'good', comment: '★ D-N05 带宽倒挂门控' },
          { code: '        "rls_min_samples": 4,' },
          { code: '        "rls_forgetting_factor": 0.92,' },
          { code: '        "rls_profile_path": "/d11/conf/rls_profile_qwen25-72b.json",' },
          { code: '        "max_node_inflight_soft_cap": 10' },
          { code: '      }' },
          { code: '    },' },
          { code: '    "render_config": { "enable": false }' },
          { code: '  }' },
          { code: '}' },
        ],
      }) +
      renderUserConfigBlock({
        id: 'bench-dsv41-32npu',
        title: '展开查看 32 卡 DeepSeek-V4.1 (Mooncake 后端 · 突发 -52.3%) 完整 user_config.json',
        filename: 'user_config_deepseek-v41_32npu_mooncake.json',
        format: 'json',
        tone: 'good',
        badge: '32×910B3 · Mooncake',
        badgeCls: 'vi',
        lines: [
          { code: '{' },
          { code: '  "version": "v2.0",' },
          { code: '  "motor_coordinator_config": {' },
          { code: '    "api_config": { "coordinator_api_host": "0.0.0.0", "coordinator_api_infer_port": 1025, "coordinator_api_mgmt_port": 1026, "coordinator_obs_port": 1027 },' },
          { code: '    "inference_workers_config": { "num_workers": 8, "worker_metaserver_base_port": 12000 },' },
          { code: '    "scheduler_config": {' },
          { code: '      "scheduler_type": "kv_cache_affinity",' },
          { code: '      "prefill_scheduler_type": "kv_cache_affinity",' },
          { code: '      "decode_scheduler_type": "load_balance",' },
          { code: '      "kv_conductor_config": {' },
          { code: '        "conductor_service": "127.0.0.1",' },
          { code: '        "http_server_port": 13333,' },
          { code: '        "store_backend": "Mooncake",', hl: 'good', comment: '★ 切换为 Mooncake Transfer Engine 共享池后端（32 卡突发压降 -52.3%）' },
          { code: '        "block_size": 128,' },
          { code: '        "engine_type": "vLLM",' },
          { code: '        "model_path": "/mnt/weight/DeepSeek-V4.1-Flash-w8a8",', hl: 'warn', comment: 'MLA 极致压缩架构，Mooncake L2 传输极划算' },
          { code: '        "global_hit": true', hl: 'good' },
          { code: '      },' },
          { code: '      "kv_affinity": {' },
          { code: '        "mode": "ttft_clock",', hl: 'good', comment: '★ 生产完全体 D11 v2 双虚拟时钟' },
          { code: '        "transfer_mode": "layerwise",', hl: 'good', comment: '★ 实测 unified + layerwise=1 把突发 Warm 从 11.8s 压至 5.64s (-52.3%)' },
          { code: '        "block_bytes_mb": 8.58,', hl: 'warn', comment: 'DeepSeek MLA 标准 128-tok 块体积 (~8.58 MiB)' },
          { code: '        "enable_online_rls": true,' },
          { code: '        "enable_partial_cache_bypass": true,' },
          { code: '        "rls_min_samples": 4,' },
          { code: '        "rls_forgetting_factor": 0.92,' },
          { code: '        "rls_profile_path": "/d11/conf/rls_profile_dsv41_mooncake.json",' },
          { code: '        "max_node_inflight_soft_cap": 10' },
          { code: '      }' },
          { code: '    },' },
          { code: '    "render_config": { "enable": false }' },
          { code: '  }' },
          { code: '}' },
        ],
      }) + `</div>`;
  }

  const c4 = document.getElementById('b-sec4-config');
  if (c4) {
    c4.innerHTML = `<div class="cfg-stack">` +
      renderUserConfigBlock({
        id: 'bench-prod-ds',
        title: '展开查看 ★ 生产级完全体标准模板 ①：DeepSeek-V2-Lite (MLA · 8–36卡) user_config.json',
        filename: 'user_config_deepseek-v2-lite_prod.json',
        format: 'json',
        tone: 'good',
        badge: 'MLA · MAE 48.6ms',
        badgeCls: 'em',
        lines: buildMotorUserConfigLines('deepseek-v2-lite', 'c'),
      }) +
      renderUserConfigBlock({
        id: 'bench-prod-30b',
        title: '展开查看 ★ 生产级完全体标准模板 ②：Qwen3-30B-A3B (稀疏 MoE · 16–34卡) user_config.json',
        filename: 'user_config_qwen3-30b-a3b_prod.json',
        format: 'json',
        tone: 'good',
        badge: 'MoE · 突发 -66.4%',
        badgeCls: 'em',
        lines: buildMotorUserConfigLines('qwen3-30b-a3b', 'c'),
      }) +
      renderUserConfigBlock({
        id: 'bench-prod-32b',
        title: '展开查看 ★ 生产级完全体标准模板 ③：Qwen3-32B BF16 (64L 大稠密 · 16–34卡) user_config.json',
        filename: 'user_config_qwen3-32b_prod.json',
        format: 'json',
        tone: 'good',
        badge: 'Dense · 突发 -40.8%',
        badgeCls: 'em',
        lines: buildMotorUserConfigLines('qwen3-32b', 'c'),
      }) + `</div>`;
  }
}

function drawBenchProd3Model() {
  const canvas = document.getElementById('bench-prod-3model');
  if (!canvas || !DATA) return;
  const specs = [
    { k: 'deepseek-v2-lite', lbl: 'DeepSeek-V2-Lite', sub: '8卡 · 27L MLA' },
    { k: 'qwen3-30b-a3b', lbl: 'Qwen3-30B-A3B', sub: '16卡 · 48L MoE' },
    { k: 'qwen3-32b', lbl: 'Qwen3-32B BF16', sub: '16卡 · 64L Dense' },
  ].filter(s => DATA.ab_models[s.k] && DATA.ab_models[s.k].arms.arm_c_production);
  if (!specs.length) return;

  const { ctx, w, h } = setupHiDpiCanvas(canvas, 255);
  ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#060910'; ctx.fillRect(0, 0, w, h);
  const pad = { l: 118, r: 130, t: 30, b: 14 }, pw = w - pad.l - pad.r, maxMs = 2850;
  ctx.font = 'bold 10.5px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'left';
  ctx.fillStyle = '#f43f5e'; ctx.fillText('■ 老算法 Arm A', pad.l, 16);
  ctx.fillStyle = '#f59e0b'; ctx.fillText('■ 裸版 D11 Arm B', pad.l + 94, 16);
  ctx.fillStyle = '#10b981'; ctx.fillText('■ ★ 生产完全体 Arm C', pad.l + 200, 16);

  const rowH = (h - pad.t - pad.b) / specs.length;
  specs.forEach((sp, i) => {
    const ab = DATA.ab_models[sp.k].arms;
    const A = ab.arm_a_unified.summary, B = ab.arm_b_ttft_clock.summary, C = ab.arm_c_production.summary;
    const y = pad.t + i * rowH + 4;
    ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 11px -apple-system, PingFang SC, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(sp.lbl, pad.l - 10, y + 24);
    ctx.fillStyle = '#64748b'; ctx.font = '9.5px ui-monospace, Menlo, monospace';
    ctx.fillText(sp.sub, pad.l - 10, y + 38);

    const bars = [
      { v: A.burst_ttft_p95_ms, col: '#f43f5e', t: `${A.burst_ttft_p95_ms}ms (占${(A.burst_max_node_share*100).toFixed(0)}%)` },
      { v: B.burst_ttft_p95_ms, col: '#f59e0b', t: `${B.burst_ttft_p95_ms}ms (裸版)` },
      { v: C.burst_ttft_p95_ms, col: '#10b981', t: `${C.burst_ttft_p95_ms}ms (${((C.burst_ttft_p95_ms - B.burst_ttft_p95_ms)/B.burst_ttft_p95_ms*100).toFixed(1)}%)` },
    ];
    bars.forEach((b, j) => {
      const by = y + j * 19, bw = Math.max(8, (Math.min(maxMs, b.v) / maxMs) * pw);
      ctx.fillStyle = '#111827'; ctx.fillRect(pad.l, by, pw, 13);
      ctx.fillStyle = b.col; ctx.fillRect(pad.l, by, bw, 13);
      ctx.fillStyle = b.col === '#10b981' ? '#a7f3d0' : '#e2e8f0';
      ctx.font = 'bold 9.5px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
      ctx.fillText(b.t, pad.l + bw + 5, by + 10);
    });
  });
}

window.addEventListener('DOMContentLoaded', initBenchmarks);
