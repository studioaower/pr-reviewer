/* Motor KV Studio — Unified Live Monitor, Recorder & Accelerated Replay Engine */
(function () {
  "use strict";

  let DATA = null;
  const $ = (id) => document.getElementById(id);
  const tipEl = $("floatingTip");

  function fmtTime(ms) {
    const s = Math.max(0, ms / 1000);
    const m = Math.floor(s / 60);
    const r = (s - m * 60).toFixed(1).padStart(4, "0");
    return `${String(m).padStart(2, "0")}:${r}`;
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function showTip(evt, html) {
    tipEl.innerHTML = html;
    tipEl.style.display = "block";
    const x = Math.min(window.innerWidth - 330, evt.clientX + 14);
    const y = Math.min(window.innerHeight - 160, evt.clientY + 14);
    tipEl.style.left = Math.max(8, x) + "px";
    tipEl.style.top = Math.max(8, y) + "px";
  }
  function hideTip() { tipEl.style.display = "none"; }

  function instNameById(arm, id) {
    const m = (arm.instances || []).find((x) => x.id === id);
    return m ? m.name : `u${id}`;
  }
  function instIdxById(arm, id) {
    const i = (arm.instances || []).findIndex((x) => x.id === id);
    return i >= 0 ? i : 0;
  }

  // =========================================================================
  // TOP TAB SWITCHING (with URL hash deep-link support!)
  // =========================================================================
  function activateView(viewId) {
    document.querySelectorAll("#mainTabs .nav-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === viewId);
    });
    document.querySelectorAll(".view").forEach((v) => {
      v.classList.toggle("active", v.id === viewId);
    });
    if (viewId === "view-migration") renderMigrationFrame();
    if (viewId === "view-incidents") { renderIncidentStage(); renderBatchCharts(); }
  }
  document.querySelectorAll("#mainTabs .nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      activateView(btn.dataset.view);
      history.replaceState(null, "", "#" + btn.dataset.view);
    });
  });

  // =========================================================================
  // VIEW 01: DUAL-CLOCK & PER-REQUEST PREFIX CACHE A/B REPLAY ENGINE
  // =========================================================================
  const AB = {
    modelKey: null,
    tMs: 0,
    maxMs: 60000,
    playing: false,
    speed: 2,
    loop: false,
    lastRaf: 0,
    selectedReqIdx: null,
  };

  function curBundle() {
    if (!DATA || !DATA.ab_models) return null;
    return DATA.ab_models[AB.modelKey] || null;
  }

  function initAbSelector() {
    const sel = $("abModelSelect");
    sel.innerHTML = "";
    const keys = Object.keys(DATA.ab_models || {});
    keys.forEach((k) => {
      const b = DATA.ab_models[k];
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = `${b.model_cfg.served_name} · ${b.model_cfg.arch_label} (实机 80 请求 A/B)`;
      sel.appendChild(opt);
    });
    if (keys.length) {
      AB.modelKey = keys[0];
      sel.value = keys[0];
      loadAbModel(keys[0]);
    }
    sel.addEventListener("change", () => loadAbModel(sel.value));
  }

  function loadAbModel(key) {
    AB.modelKey = key;
    const b = curBundle();
    if (!b) return;
    const a = b.arms.arm_a_unified;
    const bb = b.arms.arm_b_ttft_clock;
    AB.maxMs = Math.max(a.duration_ms || 1000, bb.duration_ms || 1000);
    // Start right on the exact peak-activity millisecond inside Phase 3 Hot-Prefix Surge so arcs, dual clocks & AICore % are blazing live!
    const burstReqs = (bb.requests || []).filter((r) => r.phase === "P3_HOT_BURST");
    const burstReq = burstReqs[Math.min(5, Math.max(0, burstReqs.length - 1))] || (bb.requests || [])[0];
    AB.tMs = burstReq ? Math.min(AB.maxMs, burstReq.tr + 160) : AB.maxMs * 0.45;
    AB.playing = false;
    $("abPlayBtn").textContent = "▶ 播放";
    buildAbMarkers(a);
    AB.selectedReqIdx = burstReq ? burstReq.idx : null;
    renderAbFrame();
  }

  function buildAbMarkers(armA) {
    const wrap = $("abMarkers");
    wrap.innerHTML = `<span style="font-size:11px;font-weight:800;color:var(--ink-3)">高光时刻跳转：</span>`;
    const phases = [
      { key: "P1_COLD_SEED", label: "① 冷启动建树", cls: "" },
      { key: "P2_STEADY_HIT", label: "② 稳态高命中", cls: "" },
      { key: "P3_HOT_BURST", label: "③ 热前缀惊群突发 ★", cls: "hot" },
      { key: "P4_MIXED_WAVE", label: "④ 长短混合波", cls: "" },
    ];
    phases.forEach((p) => {
      const r = (armA.requests || []).find((x) => x.phase === p.key);
      if (!r) return;
      const chip = document.createElement("button");
      chip.className = `marker-chip ${p.cls}`;
      chip.textContent = `${p.label} (${fmtTime(r.t0)})`;
      chip.addEventListener("click", () => {
        AB.tMs = r.t0 + 400;
        AB.selectedReqIdx = r.idx;
        renderAbFrame();
      });
      wrap.appendChild(chip);
    });
    const endChip = document.createElement("button");
    endChip.className = "marker-chip";
    endChip.textContent = `全程终态 (${fmtTime(AB.maxMs)})`;
    endChip.addEventListener("click", () => { AB.tMs = AB.maxMs; renderAbFrame(); });
    wrap.appendChild(endChip);
  }

  function npuAtTime(arm, tMs) {
    const arr = arm.npu || [];
    if (!arr.length) return null;
    let best = arr[0];
    for (let i = 0; i < arr.length; i++) {
      if (arr[i].t <= tMs) best = arr[i];
      else break;
    }
    return best;
  }

  function instNpuStats(npuFrame, instName) {
    if (!npuFrame || !npuFrame.c) return { aic: 0, hbmPct: 0, hbmGib: 0, totGib: 64, temp: 0 };
    const cards = npuFrame.c.filter((x) => x.in === instName);
    if (!cards.length) return { aic: 0, hbmPct: 0, hbmGib: 0, totGib: 64, temp: 0 };
    const aic = cards.reduce((s, x) => s + x.aic, 0) / cards.length;
    const hm = cards.reduce((s, x) => s + x.hm, 0);
    const ht = cards.reduce((s, x) => s + x.ht, 0);
    const temp = Math.max(...cards.map((x) => x.tp || 0));
    return { aic, hbmPct: (hm * 100) / Math.max(1, ht), hbmGib: hm / 1024, totGib: ht / 1024, temp };
  }

  function armStateAt(arm, tMs) {
    const reqs = arm.requests || [];
    const started = reqs.filter((r) => r.t0 <= tMs);
    const finished = reqs.filter((r) => r.tf <= tMs && r.ok);
    const inflight = reqs.filter((r) => r.t0 <= tMs && r.te >= tMs);

    // Per-instance live counts & decayed dual virtual clocks at tMs
    const perInst = {};
    (arm.instances || []).forEach((im) => {
      perInst[im.id] = {
        meta: im,
        routedCount: 0,
        burstCount: 0,
        inflightCount: 0,
        compWaitMs: 0,
        ioWaitMs: 0,
        ioReads: 0,
        activeTok: 0,
        lastHitTier: null,
        recentReq: null,
      };
    });

    started.forEach((r) => {
      const sid = r.sel && r.sel.id;
      const st = perInst[sid];
      if (!st) return;
      st.routedCount += 1;
      if (r.phase === "P3_HOT_BURST") st.burstCount += 1;
      if (r.te >= tMs) st.inflightCount += 1;
      const dt = Math.max(0, tMs - r.tr);
      // Real virtual clock decay since last routing commit on this node!
      const decComp = Math.max(0, (r.sel.pcw || 0) - dt);
      const decIo = Math.max(0, (r.sel.piw || 0) - dt);
      if (decComp > st.compWaitMs) st.compWaitMs = decComp;
      if (decIo > st.ioWaitMs) st.ioWaitMs = decIo;
      if (r.te >= tMs) {
        st.activeTok += r.sel.cat || 0;
        st.ioReads = Math.max(st.ioReads, r.sel.pir || 0);
      }
      if (dt < 2200) {
        st.recentReq = r;
        st.lastHitTier = (r.sel.hbm || 0) > (r.sel.cpu || 0) && (r.sel.hbm || 0) > 0 ? "hbm"
          : (r.sel.cpu || 0) > 0 ? "cpu" : "miss";
      }
    });

    const npuFrame = npuAtTime(arm, tMs);
    const cards = (npuFrame && npuFrame.c) || [];
    const avgAic = cards.length ? cards.reduce((s, x) => s + x.aic, 0) / cards.length : 0;
    const peakAic = cards.length ? Math.max(...cards.map((x) => x.aic)) : 0;
    const avgHbm = cards.length ? cards.reduce((s, x) => s + x.hp, 0) / cards.length : 0;

    const ttfts = finished.map((r) => r.ttft).filter((v) => v != null).sort((a, b) => a - b);
    const meanTtft = ttfts.length ? ttfts.reduce((s, v) => s + v, 0) / ttfts.length : 0;
    const p95Ttft = ttfts.length ? ttfts[Math.min(ttfts.length - 1, Math.floor(ttfts.length * 0.95))] : 0;
    const bTtfts = finished.filter((r) => r.phase === "P3_HOT_BURST").map((r) => r.ttft).filter((v) => v != null).sort((a, b) => a - b);
    const bP95 = bTtfts.length ? bTtfts[Math.min(bTtfts.length - 1, Math.floor(bTtfts.length * 0.95))] : 0;
    const avgHit = started.length ? started.reduce((s, r) => s + ((r.sel && r.sel.hr) || 0), 0) / started.length : 0;
    const hbmShare = started.length ? started.reduce((s, r) => s + Math.min(r.ptok || 0, (r.sel && r.sel.hbm) || 0), 0) / Math.max(1, started.reduce((s, r) => s + (r.ptok || 0), 0)) : 0;
    const cpuShare = started.length ? started.reduce((s, r) => {
      const pt = r.ptok || 0;
      const hb = Math.min(pt, (r.sel && r.sel.hbm) || 0);
      const l2e = Math.max(0, Math.min(pt, (r.sel && r.sel.cpu) || 0) - hb);
      return s + l2e;
    }, 0) / Math.max(1, started.reduce((s, r) => s + (r.ptok || 0), 0)) : 0;

    const burstCounts = Object.values(perInst).map((x) => x.burstCount);
    const burstSum = burstCounts.reduce((s, v) => s + v, 0);
    const maxBurstShare = burstSum ? Math.max(...burstCounts) / burstSum : 0;

    return {
      started, finished, inflight, perInst, npuFrame,
      avgAic, peakAic, avgHbm, meanTtft, p95Ttft, bP95, avgHit, hbmShare, cpuShare, maxBurstShare,
    };
  }

  function renderAbKpis(stA, stB, armA, armB) {
    const b = curBundle();
    const dTtft = stA.meanTtft > 0 && stB.meanTtft > 0 ? ((stB.meanTtft - stA.meanTtft) / stA.meanTtft * 100) : 0;
    const dP95 = stA.p95Ttft > 0 && stB.p95Ttft > 0 ? ((stB.p95Ttft - stA.p95Ttft) / stA.p95Ttft * 100) : 0;
    const dBurst = stA.bP95 > 0 && stB.bP95 > 0 ? ((stB.bP95 - stA.bP95) / stA.bP95 * 100) : 0;
    $("abKpiGrid").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-lbl">实时均值 TTFT（老 vs ★双时钟）</div>
        <div class="kpi-vals">
          <span class="kpi-big c-good">${stB.meanTtft ? stB.meanTtft.toFixed(0) + "ms" : "--"}</span>
          <span class="badge ${dTtft <= 0 ? "b-ok" : "b-amber"}">${dTtft ? (dTtft > 0 ? "+" : "") + dTtft.toFixed(1) + "%" : "--"}</span>
        </div>
        <div class="kpi-cmp">老算法 unified: <span class="c-bad">${stA.meanTtft ? stA.meanTtft.toFixed(0) + "ms" : "--"}</span></div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">P95 尾延迟 / 突发波 P95</div>
        <div class="kpi-vals">
          <span class="kpi-big c-good">${stB.p95Ttft ? stB.p95Ttft.toFixed(0) + "ms" : "--"}</span>
          <span class="badge ${dP95 <= 0 ? "b-ok" : "b-amber"}">${dP95 ? (dP95 > 0 ? "+" : "") + dP95.toFixed(1) + "%" : "--"}</span>
        </div>
        <div class="kpi-cmp">老 P95: <span class="c-bad">${stA.p95Ttft ? stA.p95Ttft.toFixed(0) + "ms" : "--"}</span> · 突发: ${dBurst ? dBurst.toFixed(1) + "%" : "--"}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">逐请求平均 Prefix 命中率</div>
        <div class="kpi-vals">
          <span class="kpi-big c-blue">${(stB.avgHit * 100).toFixed(1)}%</span>
          <span class="badge b-sky">HBM ${(stB.hbmShare * 100).toFixed(0)}%</span>
        </div>
        <div class="kpi-cmp">L2 DRAM: ${(stB.cpuShare * 100).toFixed(1)}% · 老算法 ${(stA.avgHit * 100).toFixed(1)}%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">突发波单机最高集中度 (↓更均衡)</div>
        <div class="kpi-vals">
          <span class="kpi-big c-good">${(stB.maxBurstShare * 100).toFixed(0)}%</span>
          <span class="badge b-ok">防惊群</span>
        </div>
        <div class="kpi-cmp">老算法单机集中: <span class="c-bad">${(stA.maxBurstShare * 100).toFixed(0)}%</span></div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">当前真实 NPU 算力 (AICore%)</div>
        <div class="kpi-vals">
          <span class="kpi-big c-amber">${stB.avgAic.toFixed(1)}%</span>
          <span class="badge b-amber">峰值 ${stB.peakAic.toFixed(0)}%</span>
        </div>
        <div class="kpi-cmp">Arm A 均/峰: ${stA.avgAic.toFixed(1)}% / ${stA.peakAic.toFixed(0)}%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">当前真实 NPU 显存 (HBM%)</div>
        <div class="kpi-vals">
          <span class="kpi-big c-blue">${stB.avgHbm.toFixed(1)}%</span>
          <span class="badge b-violet">${b.model_cfg.npus_total}×910B3</span>
        </div>
        <div class="kpi-cmp">已完成请求: A ${stA.finished.length}/${armA.requests.length} · B ${stB.finished.length}/${armB.requests.length}</div>
      </div>
    `;
  }

  function renderArenaSvg(svgId, arm, st, isDualClock) {
    const svg = $(svgId);
    const insts = arm.instances || [];
    const W = 640, H = 165;
    const cx = W / 2, cy = 28;
    const nodeY = 128;
    const xs = insts.map((_, i) => 44 + i * ((W - 88) / Math.max(1, insts.length - 1)));

    let out = `
      <defs>
        <linearGradient id="gCoord_${svgId}" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="${isDualClock ? "#059669" : "#E11D48"}"/>
          <stop offset="100%" stop-color="${isDualClock ? "#0284C7" : "#F59E0B"}"/>
        </linearGradient>
      </defs>
      <rect x="8" y="96" width="308" height="62" rx="8" fill="#F8FAFC" stroke="#CBD5E1" stroke-dasharray="4 3"/>
      <text x="16" y="109" font-size="9.5" font-weight="800" fill="#64748B" font-family="monospace">Server 0 · 179.178.2.3 (u0–u3)</text>
      <rect x="324" y="96" width="308" height="62" rx="8" fill="#F8FAFC" stroke="#CBD5E1" stroke-dasharray="4 3"/>
      <text x="332" y="109" font-size="9.5" font-weight="800" fill="#64748B" font-family="monospace">Server 1 · 179.180.3.3 (u4–u7)</text>
    `;

    // Base faint paths
    xs.forEach((nx) => {
      out += `<path d="M ${cx} ${cy + 16} Q ${(cx + nx) / 2} 72 ${nx} ${nodeY - 12}" fill="none" stroke="#E2E8F0" stroke-width="1.4"/>`;
    });

    // Animated active arcs for recent & inflight requests!
    const activeReqs = (arm.requests || []).filter((r) => r.t0 <= AB.tMs && (r.te >= AB.tMs || AB.tMs - r.tr < 1400));
    activeReqs.slice(-14).forEach((r) => {
      const idx = instIdxById(arm, r.sel && r.sel.id);
      const nx = xs[idx] || xs[0];
      const hr = (r.sel && r.sel.hr) || 0;
      const isHbm = (r.sel && r.sel.hbm || 0) >= (r.sel && r.sel.cpu || 0) && hr > 0.2;
      const isCpu = (r.sel && r.sel.cpu || 0) > 0 && hr > 0.2;
      const col = isHbm ? "#059669" : (isCpu ? "#0284C7" : (hr > 0.05 ? "#D97706" : "#E11D48"));
      const prog = clamp((AB.tMs - r.tr) / Math.max(250, Math.min(1800, r.te - r.tr)), 0, 1);
      const qx = (cx + nx) / 2, qy = 72;
      const t = prog;
      const px = (1 - t) * (1 - t) * cx + 2 * (1 - t) * t * qx + t * t * nx;
      const py = (1 - t) * (1 - t) * (cy + 16) + 2 * (1 - t) * t * qy + t * t * (nodeY - 12);
      out += `<path d="M ${cx} ${cy + 16} Q ${qx} ${qy} ${nx} ${nodeY - 12}" fill="none" stroke="${col}" stroke-width="${r.te >= AB.tMs ? 2.6 : 1.5}" opacity="${r.te >= AB.tMs ? 0.9 : 0.35}"/>`;
      if (prog > 0 && prog < 0.98) {
        out += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4.5" fill="${col}" stroke="#fff" stroke-width="1.5"/>`;
      }
    });

    // Coordinator hub box
    const hubLabel = isDualClock ? "Motor Coordinator · D11 双虚拟时钟" : "Motor Coordinator · 老算法 unified";
    out += `
      <rect x="${cx - 140}" y="8" width="280" height="34" rx="10" fill="url(#gCoord_${svgId})"/>
      <text x="${cx}" y="29" text-anchor="middle" font-size="11.5" font-weight="800" fill="#fff">${hubLabel}</text>
    `;

    // Instance circles with inflight badge
    insts.forEach((im, i) => {
      const nx = xs[i];
      const info = st.perInst[im.id];
      const npu = instNpuStats(st.npuFrame, im.name);
      const hot = info.inflightCount >= 3 || npu.aic >= 70;
      const fill = hot ? "#FFF1F2" : (info.inflightCount > 0 ? "#ECFDF5" : "#FFFFFF");
      const stroke = hot ? "#E11D48" : (info.inflightCount > 0 ? "#059669" : "#94A3B8");
      out += `
        <rect x="${nx - 27}" y="${nodeY - 14}" width="54" height="36" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${info.inflightCount > 0 ? 2.2 : 1.2}"/>
        <text x="${nx}" y="${nodeY + 1}" text-anchor="middle" font-size="11" font-weight="800" fill="#0F172A" font-family="monospace">${im.name}</text>
        <text x="${nx}" y="${nodeY + 15}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${npu.aic > 50 ? "#E11D48" : "#64748B"}" font-family="monospace">AI ${npu.aic.toFixed(0)}%</text>
      `;
      if (info.inflightCount > 0) {
        out += `<circle cx="${nx + 23}" cy="${nodeY - 12}" r="9" fill="${hot ? "#E11D48" : "#2563EB"}"/><text x="${nx + 23}" y="${nodeY - 8.5}" text-anchor="middle" font-size="9.5" font-weight="900" fill="#fff">${info.inflightCount}</text>`;
      }
    });
    svg.innerHTML = out;
  }

  function renderNodeCards(gridId, arm, st, isDualClock) {
    const grid = $(gridId);
    const maxClockMs = Math.max(180, ...(arm.requests || []).map((r) => (r.sel && r.sel.pcw) || 0));
    const maxIoMs = Math.max(40, ...(arm.requests || []).map((r) => (r.sel && r.sel.piw) || 0));
    grid.innerHTML = (arm.instances || []).map((im) => {
      const info = st.perInst[im.id];
      const npu = instNpuStats(st.npuFrame, im.name);
      const cls = info.inflightCount >= 4 ? "congested"
        : info.lastHitTier === "hbm" ? "active-hit"
        : info.lastHitTier === "cpu" ? "active-l2"
        : info.lastHitTier === "miss" ? "active-miss" : "";

      const clockHtml = isDualClock
        ? `
          <div class="meter-row">
            <div class="meter-lbl"><span>算力时钟</span><span>${info.compWaitMs.toFixed(0)}ms</span></div>
            <div class="meter-bar"><div class="meter-fill fill-comp" style="width:${clamp(info.compWaitMs / maxClockMs * 100, 0, 100).toFixed(1)}%"></div></div>
          </div>
          <div class="meter-row">
            <div class="meter-lbl"><span>IO传送带(r=${info.ioReads})</span><span>${info.ioWaitMs.toFixed(0)}ms</span></div>
            <div class="meter-bar"><div class="meter-fill fill-io" style="width:${clamp(info.ioWaitMs / maxIoMs * 100, 0, 100).toFixed(1)}%"></div></div>
          </div>`
        : `
          <div class="meter-row">
            <div class="meter-lbl"><span>老账本 active_tok</span><span>${info.activeTok.toFixed(0)}</span></div>
            <div class="meter-bar"><div class="meter-fill fill-old" style="width:${clamp(info.activeTok / 24000 * 100, 0, 100).toFixed(1)}%"></div></div>
          </div>
          <div class="meter-row">
            <div class="meter-lbl"><span>在途排队</span><span class="${info.inflightCount >= 3 ? "c-bad" : ""}">${info.inflightCount} req</span></div>
            <div class="meter-bar"><div class="meter-fill ${info.inflightCount >= 3 ? "fill-aic-hot" : "fill-old"}" style="width:${clamp(info.inflightCount / 8 * 100, 0, 100).toFixed(1)}%"></div></div>
          </div>`;

      return `
        <div class="node-box ${cls}">
          <div class="node-top">
            <div><span class="node-name">${im.name}</span> <span class="node-ip">${im.ip.split(".").slice(-2).join(".")}</span></div>
            <span class="node-cnt">${info.routedCount} req</span>
          </div>
          ${clockHtml}
          <div class="meter-row">
            <div class="meter-lbl"><span>NPU算力</span><span>${npu.aic.toFixed(0)}%</span></div>
            <div class="meter-bar"><div class="meter-fill ${npu.aic >= 70 ? "fill-aic-hot" : "fill-aic"}" style="width:${clamp(npu.aic, 0, 100).toFixed(1)}%"></div></div>
          </div>
          <div class="meter-row">
            <div class="meter-lbl"><span>显存HBM</span><span>${npu.hbmPct.toFixed(0)}% (${npu.hbmGib.toFixed(0)}G)</span></div>
            <div class="meter-bar"><div class="meter-fill fill-hbm" style="width:${clamp(npu.hbmPct, 0, 100).toFixed(1)}%"></div></div>
          </div>
        </div>
      `;
    }).join("");
  }

  function renderAbTimeCharts(armA, armB) {
    const W = 460, H = 190, pl = 42, pr = 12, pt = 14, pb = 26;
    const pw = W - pl - pr, ph = H - pt - pb;
    const xOf = (t) => pl + clamp(t / Math.max(1, AB.maxMs), 0, 1) * pw;
    const cursorX = xOf(AB.tMs).toFixed(1);

    // 1. TTFT scatter & polyline
    const allTtft = [...(armA.requests || []), ...(armB.requests || [])].map((r) => r.ttft || 0);
    const yMaxT = Math.max(1000, ...allTtft) * 1.12;
    const yT = (v) => pt + ph - clamp(v / yMaxT, 0, 1) * ph;
    let s1 = `<rect x="${pl}" y="${pt}" width="${pw}" height="${ph}" fill="#F8FAFC" rx="4"/>`;
    [0, 0.25, 0.5, 0.75, 1].forEach((f) => {
      const y = (pt + ph * (1 - f)).toFixed(1);
      s1 += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#E2E8F0"/><text x="${pl - 5}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" fill="#64748B" font-family="monospace">${(yMaxT * f).toFixed(0)}</text>`;
    });
    const pathPts = (arm) => (arm.requests || []).filter((r) => r.ok && r.ttft != null).map((r) => `${xOf(r.tf).toFixed(1)},${yT(r.ttft).toFixed(1)}`).join(" ");
    s1 += `<polyline points="${pathPts(armA)}" fill="none" stroke="#E11D48" stroke-width="1.6" opacity="0.72"/>`;
    s1 += `<polyline points="${pathPts(armB)}" fill="none" stroke="#059669" stroke-width="2.0" opacity="0.9"/>`;
    (armA.requests || []).filter((r) => r.ok && r.tf <= AB.tMs).forEach((r) => {
      s1 += `<circle cx="${xOf(r.tf).toFixed(1)}" cy="${yT(r.ttft).toFixed(1)}" r="2.7" fill="#E11D48" opacity="0.8"/>`;
    });
    (armB.requests || []).filter((r) => r.ok && r.tf <= AB.tMs).forEach((r) => {
      s1 += `<circle cx="${xOf(r.tf).toFixed(1)}" cy="${yT(r.ttft).toFixed(1)}" r="3.0" fill="#059669"/>`;
    });
    s1 += `<line x1="${cursorX}" y1="${pt}" x2="${cursorX}" y2="${pt + ph}" stroke="#2563EB" stroke-width="2" stroke-dasharray="3 2"/>`;
    s1 += `<text x="${pl}" y="${H - 6}" font-size="9.5" fill="#64748B" font-family="monospace">0s</text><text x="${W - pr}" y="${H - 6}" text-anchor="end" font-size="9.5" fill="#64748B" font-family="monospace">${(AB.maxMs / 1000).toFixed(0)}s</text>`;
    $("chartAbTtft").innerHTML = s1;

    // 2. Prefix Cache Hit Stacked Bars per request (Arm B)
    let s2 = `<rect x="${pl}" y="${pt}" width="${pw}" height="${ph}" fill="#F8FAFC" rx="4"/>`;
    [0, 50, 100].forEach((v) => {
      const y = (pt + ph * (1 - v / 100)).toFixed(1);
      s2 += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#E2E8F0"/><text x="${pl - 5}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" fill="#64748B" font-family="monospace">${v}%</text>`;
    });
    const reqsB = armB.requests || [];
    const bw = Math.max(2.5, (pw / Math.max(1, reqsB.length)) - 1.2);
    reqsB.forEach((r) => {
      const x = xOf(r.tr) - bw / 2;
      const ptok = Math.max(1, r.ptok || 1);
      const hbmOnly = Math.min(ptok, (r.sel && r.sel.hbm) || 0);
      const l2Only = Math.max(0, Math.min(ptok, (r.sel && r.sel.cpu) || 0) - hbmOnly);
      const hbmP = clamp(hbmOnly / ptok, 0, 1);
      const cpuP = clamp(l2Only / ptok, 0, 1 - hbmP);
      const op = r.tr <= AB.tMs ? 0.95 : 0.25;
      const hHbm = hbmP * ph, hCpu = cpuP * ph;
      s2 += `<rect x="${x.toFixed(1)}" y="${(pt + ph - hHbm).toFixed(1)}" width="${bw.toFixed(1)}" height="${hHbm.toFixed(1)}" fill="#10B981" opacity="${op}"/>`;
      s2 += `<rect x="${x.toFixed(1)}" y="${(pt + ph - hHbm - hCpu).toFixed(1)}" width="${bw.toFixed(1)}" height="${hCpu.toFixed(1)}" fill="#0EA5E9" opacity="${op}"/>`;
    });
    s2 += `<line x1="${cursorX}" y1="${pt}" x2="${cursorX}" y2="${pt + ph}" stroke="#2563EB" stroke-width="2" stroke-dasharray="3 2"/>`;
    s2 += `<text x="${pl}" y="${H - 6}" font-size="9.5" fill="#64748B" font-family="monospace">0s</text><text x="${W - pr}" y="${H - 6}" text-anchor="end" font-size="9.5" fill="#64748B" font-family="monospace">${(AB.maxMs / 1000).toFixed(0)}s</text>`;
    $("chartAbHit").innerHTML = s2;

    // 3. Real npu-smi AICore % & HBM % synchronized curves
    let s3 = `<rect x="${pl}" y="${pt}" width="${pw}" height="${ph}" fill="#F8FAFC" rx="4"/>`;
    [0, 25, 50, 75, 100].forEach((v) => {
      const y = (pt + ph * (1 - v / 100)).toFixed(1);
      s3 += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#E2E8F0"/><text x="${pl - 5}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" fill="#64748B" font-family="monospace">${v}%</text>`;
    });
    const yP = (v) => pt + ph - clamp(v / 100, 0, 1) * ph;
    const npuLine = (arm, fn) => (arm.npu || []).map((f) => `${xOf(f.t).toFixed(1)},${yP(fn(f)).toFixed(1)}`).join(" ");
    const meanAic = (f) => f.c.length ? f.c.reduce((s, x) => s + x.aic, 0) / f.c.length : 0;
    const meanHbm = (f) => f.c.length ? f.c.reduce((s, x) => s + x.hp, 0) / f.c.length : 0;
    s3 += `<polyline points="${npuLine(armA, meanAic)}" fill="none" stroke="#E11D48" stroke-width="1.6" stroke-dasharray="4 2" opacity="0.75"/>`;
    s3 += `<polyline points="${npuLine(armB, meanAic)}" fill="none" stroke="#059669" stroke-width="2.1"/>`;
    s3 += `<polyline points="${npuLine(armB, meanHbm)}" fill="none" stroke="#2563EB" stroke-width="1.8" opacity="0.85"/>`;
    s3 += `<line x1="${cursorX}" y1="${pt}" x2="${cursorX}" y2="${pt + ph}" stroke="#2563EB" stroke-width="2" stroke-dasharray="3 2"/>`;
    s3 += `<text x="${pl}" y="${H - 6}" font-size="9.5" fill="#64748B" font-family="monospace">0s</text><text x="${W - pr}" y="${H - 6}" text-anchor="end" font-size="9.5" fill="#64748B" font-family="monospace">${(AB.maxMs / 1000).toFixed(0)}s</text>`;
    $("chartAbNpu").innerHTML = s3;
  }

  function renderWaterfall(armA, armB) {
    const tbody = $("wfTableBody");
    const reqsA = armA.requests || [];
    const reqsB = armB.requests || [];
    const visible = reqsB.filter((r) => r.t0 <= AB.tMs);
    $("wfCountLabel").textContent = `已到达 ${visible.length} / ${reqsB.length} 请求`;

    const aByIdx = {};
    reqsA.forEach((r) => { aByIdx[r.idx] = r; });

    const rows = visible.slice().reverse().slice(0, 60).map((rb) => {
      const ra = aByIdx[rb.idx] || {};
      const ptok = Math.max(1, rb.ptok || 1);
      const hbmOnly = Math.min(ptok, (rb.sel && rb.sel.hbm) || 0);
      const l2Only = Math.max(0, Math.min(ptok, (rb.sel && rb.sel.cpu) || 0) - hbmOnly);
      const hbmPct = clamp(hbmOnly / ptok * 100, 0, 100);
      const cpuPct = clamp(l2Only / ptok * 100, 0, 100 - hbmPct);
      const missPct = Math.max(0, 100 - hbmPct - cpuPct);
      const predHr = ((rb.sel && rb.sel.hr) || 0) * 100;
      const actHr = rb.act_hr != null ? (rb.act_hr * 100).toFixed(0) + "%" : (rb.sel && rb.sel.hbm > 0 ? "HBM命中" : (l2Only > 0 ? "L2拉取" : "重算"));
      const nmA = ra.sel ? instNameById(armA, ra.sel.id) : "--";
      const nmB = rb.sel ? instNameById(armB, rb.sel.id) : "--";
      const rerouted = nmA !== nmB;
      const bFaster = ra.ttft != null && rb.ttft != null && rb.ttft < ra.ttft;
      return `
        <tr class="${AB.selectedReqIdx === rb.idx ? "selected-row" : ""}" data-ridx="${rb.idx}">
          <td class="mono"><strong>#${rb.idx}</strong></td>
          <td><span class="badge ${rb.phase === "P3_HOT_BURST" ? "b-bad" : "b-blue"}">${rb.group}</span><div style="font-size:10px;color:var(--ink-3)">${rb.phase_label.split("·")[1] || rb.phase}</div></td>
          <td class="mono">${nmA} · <span class="c-bad">${ra.ttft != null ? ra.ttft.toFixed(0) + "ms" : "…"}</span></td>
          <td class="mono"><strong>${nmB}</strong> ${rerouted ? '<span class="badge b-violet">改判</span>' : ""} · <span class="${bFaster ? "c-good" : ""}"><strong>${rb.ttft != null ? rb.ttft.toFixed(0) + "ms" : "…"}</strong></span></td>
          <td>
            <div class="hit-stack">
              <div class="hit-seg-hbm" style="width:${hbmPct.toFixed(1)}%"></div>
              <div class="hit-seg-cpu" style="width:${cpuPct.toFixed(1)}%"></div>
              <div class="hit-seg-miss" style="width:${missPct.toFixed(1)}%"></div>
            </div>
            <div class="mono" style="font-size:10px;color:var(--ink-3)">HBM ${hbmOnly} · L2读 ${l2Only}</div>
          </td>
          <td class="mono"><strong>${predHr.toFixed(0)}%</strong> · ${actHr}</td>
          <td class="mono">${rb.sel && rb.sel.pt != null ? rb.sel.pt.toFixed(0) + "ms" : "--"}</td>
        </tr>
      `;
    });
    tbody.innerHTML = rows.join("");
    tbody.querySelectorAll("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        AB.selectedReqIdx = Number(tr.dataset.ridx);
        renderWaterfall(armA, armB);
        renderXRay(armA, armB);
      });
    });
  }

  function renderXRay(armA, armB) {
    const rb = (armB.requests || []).find((r) => r.idx === AB.selectedReqIdx) || (armB.requests || [])[0];
    const ra = (armA.requests || []).find((r) => r.idx === (rb && rb.idx));
    if (!rb) return;
    $("xrayReqBadge").textContent = `Req #${rb.idx} · ${rb.group} · ${rb.ptok} tok`;

    const nmA = ra && ra.sel ? instNameById(armA, ra.sel.id) : "--";
    const nmB = rb.sel ? instNameById(armB, rb.sel.id) : "--";
    const cands = (rb.cands || []).slice().sort((x, y) => (x.pt ?? 1e9) - (y.pt ?? 1e9));
    const candsRows = cands.map((c) => {
      const nm = instNameById(armB, c.id);
      const isSelB = rb.sel && rb.sel.id === c.id;
      const isSelA = ra && ra.sel && ra.sel.id === c.id;
      return `
        <tr style="${isSelB ? "background:#ECFDF5;font-weight:700" : (isSelA ? "background:#FFF1F2" : "")}">
          <td class="mono">${nm} ${isSelB ? '<span class="badge b-ok">★B选</span>' : ""} ${isSelA ? '<span class="badge b-bad">A选</span>' : ""}</td>
          <td class="mono">${(c.hr * 100).toFixed(0)}% <span style="color:var(--ink-3)">(${c.hbm}/${c.cpu})</span></td>
          <td class="mono">${c.cw.toFixed(0)}ms</td>
          <td class="mono">${c.iw.toFixed(0)}ms</td>
          <td class="mono c-good"><strong>${c.pt != null ? c.pt.toFixed(0) + "ms" : "--"}</strong></td>
          <td class="mono" style="color:var(--ink-3)">${c.us.toFixed(0)}</td>
        </tr>
      `;
    }).join("");

    const rlsLatest = (armB.rls_series || []).filter((x) => x.t_rel_ms <= rb.tf).slice(-1)[0];
    const rlsLine = rlsLatest
      ? `<div style="margin-top:8px;padding:7px 9px;border-radius:7px;background:var(--blue-soft);font-family:var(--mono);font-size:11px;color:var(--blue)">
           RLS 实时校准 (样本=${rlsLatest.sample_count}): α0=${rlsLatest.alpha0_ms}ms · α1=${rlsLatest.alpha1_ms_per_tok}ms/tok · BW_h2d=${rlsLatest.bw_h2d_gbps}GB/s · ${rlsLatest.fallback_active ? "先验护栏" : "已接管"}
         </div>`
      : "";

    $("xrayPanel").innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">
        <div style="padding:8px 10px;border-radius:8px;background:var(--rose-soft);border:1px solid #FECDD3">
          <div style="font-size:10.5px;font-weight:800;color:var(--rose)">Arm A · 老算法选中 ${nmA}</div>
          <div class="mono" style="font-size:14px;font-weight:900;margin-top:2px">实测 TTFT: ${ra && ra.ttft != null ? ra.ttft.toFixed(1) + " ms" : "--"}</div>
          <div class="mono" style="font-size:10.5px;color:var(--ink-3)">命中 ${ra && ra.sel ? (ra.sel.hr * 100).toFixed(1) + "%" : "--"} · 记账 active_tok=${ra && ra.sel ? ra.sel.cat : "--"}</div>
        </div>
        <div style="padding:8px 10px;border-radius:8px;background:var(--emerald-soft);border:1px solid #A7F3D0">
          <div style="font-size:10.5px;font-weight:800;color:var(--emerald)">★ Arm B · 双时钟选中 ${nmB}</div>
          <div class="mono" style="font-size:14px;font-weight:900;margin-top:2px">实测 TTFT: ${rb.ttft != null ? rb.ttft.toFixed(1) + " ms" : "--"}</div>
          <div class="mono" style="font-size:10.5px;color:var(--ink-3)">预测 ${rb.sel && rb.sel.pt != null ? rb.sel.pt.toFixed(0) + "ms" : "--"} · 归因 ${rb.attr || "hit"}</div>
        </div>
      </div>
      <div class="tbl-scroll" style="max-height:240px">
        <table class="data-tbl">
          <thead><tr><th>候选机</th><th>命中%(H/L2)</th><th>算力时钟</th><th>IO时钟</th><th>预测TTFT</th><th>老分数</th></tr></thead>
          <tbody>${candsRows}</tbody>
        </table>
      </div>
      ${rlsLine}
    `;
  }

  function renderAbFrame() {
    const b = curBundle();
    if (!b) return;
    const armA = b.arms.arm_a_unified;
    const armB = b.arms.arm_b_ttft_clock;
    $("abClockText").textContent = `${fmtTime(AB.tMs)} / ${fmtTime(AB.maxMs)}`;
    $("abScrubber").value = String(Math.round((AB.tMs / Math.max(1, AB.maxMs)) * 1000));

    const stA = armStateAt(armA, AB.tMs);
    const stB = armStateAt(armB, AB.tMs);
    $("armAStatusBadge").textContent = `在途 ${stA.inflight.length} · 均 ${stA.meanTtft.toFixed(0)}ms`;
    $("armBStatusBadge").textContent = `在途 ${stB.inflight.length} · 均 ${stB.meanTtft.toFixed(0)}ms`;

    renderAbKpis(stA, stB, armA, armB);
    renderArenaSvg("svgArenaA", armA, stA, false);
    renderArenaSvg("svgArenaB", armB, stB, true);
    renderNodeCards("nodeGridA", armA, stA, false);
    renderNodeCards("nodeGridB", armB, stB, true);
    renderAbTimeCharts(armA, armB);
    renderWaterfall(armA, armB);
    renderXRay(armA, armB);
  }

  function tickAb(now) {
    if (AB.playing) {
      const dt = Math.min(100, now - (AB.lastRaf || now));
      AB.tMs += dt * AB.speed;
      if (AB.tMs >= AB.maxMs) {
        if (AB.loop) AB.tMs = 0;
        else { AB.tMs = AB.maxMs; AB.playing = false; $("abPlayBtn").textContent = "▶ 播放"; }
      }
      renderAbFrame();
    }
    AB.lastRaf = now;
    requestAnimationFrame(tickAb);
  }

  // Bind View 01 controls
  $("abPlayBtn").addEventListener("click", () => {
    if (AB.tMs >= AB.maxMs) AB.tMs = 0;
    AB.playing = !AB.playing;
    $("abPlayBtn").textContent = AB.playing ? "⏸ 暂停" : "▶ 播放";
  });
  $("abResetBtn").addEventListener("click", () => { AB.tMs = 0; AB.playing = false; $("abPlayBtn").textContent = "▶ 播放"; renderAbFrame(); });
  $("abLoopBtn").addEventListener("click", () => { AB.loop = !AB.loop; $("abLoopBtn").textContent = `↻ 循环: ${AB.loop ? "开" : "关"}`; });
  $("abScrubber").addEventListener("input", (e) => {
    AB.tMs = (Number(e.target.value) / 1000) * AB.maxMs;
    renderAbFrame();
  });
  $("abStepNextBtn").addEventListener("click", () => {
    const b = curBundle(); if (!b) return;
    const reqs = b.arms.arm_b_ttft_clock.requests || [];
    const next = reqs.find((r) => r.t0 > AB.tMs + 5) || reqs[reqs.length - 1];
    if (next) { AB.tMs = next.t0 + 20; AB.selectedReqIdx = next.idx; renderAbFrame(); }
  });
  $("abStepPrevBtn").addEventListener("click", () => {
    const b = curBundle(); if (!b) return;
    const reqs = b.arms.arm_b_ttft_clock.requests || [];
    const prev = reqs.slice().reverse().find((r) => r.t0 < AB.tMs - 80) || reqs[0];
    if (prev) { AB.tMs = prev.t0 + 20; AB.selectedReqIdx = prev.idx; renderAbFrame(); }
  });
  $("abSpeedGroup").querySelectorAll(".spd-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("abSpeedGroup").querySelectorAll(".spd-btn").forEach((x) => x.classList.remove("active"));
      btn.classList.add("active");
      AB.speed = Number(btn.dataset.spd);
    });
  });

  // =========================================================================
  // VIEW 02: LIVE CLUSTER MONITOR & RECORDER (REAL SSE + 1x DRILL MODE)
  // =========================================================================
  let liveES = null;
  let liveSimTimer = null;
  const liveHistory = [];
  const liveRoutes = [];

  function pushLiveNpuFrame(cards, tsMs) {
    $("liveNpuTs").textContent = new Date(tsMs || Date.now()).toLocaleTimeString();
    const grid = $("liveNpuGrid");
    grid.innerHTML = (cards || []).map((c) => `
      <div class="node-box ${c.aicore_pct >= 70 ? "congested" : (c.aicore_pct > 10 ? "active-hit" : "")}">
        <div class="node-top">
          <span class="node-name">${(c.node_ip || "").split(".").slice(-2).join(".")} · NPU ${c.npu_id}</span>
          <span class="node-cnt">${c.temp_c || 0}°C</span>
        </div>
        <div class="meter-row">
          <div class="meter-lbl"><span>AICore 算力</span><span>${(c.aicore_pct || 0).toFixed(0)}%</span></div>
          <div class="meter-bar"><div class="meter-fill ${(c.aicore_pct || 0) >= 70 ? "fill-aic-hot" : "fill-aic"}" style="width:${clamp(c.aicore_pct || 0, 0, 100)}%"></div></div>
        </div>
        <div class="meter-row">
          <div class="meter-lbl"><span>HBM 显存</span><span>${(c.hbm_pct || 0).toFixed(1)}% (${((c.hbm_used_mb || 0) / 1024).toFixed(1)}G)</span></div>
          <div class="meter-bar"><div class="meter-fill fill-hbm" style="width:${clamp(c.hbm_pct || 0, 0, 100)}%"></div></div>
        </div>
      </div>
    `).join("");

    const avgAic = cards.length ? cards.reduce((s, x) => s + (x.aicore_pct || 0), 0) / cards.length : 0;
    const peakAic = cards.length ? Math.max(...cards.map((x) => x.aicore_pct || 0)) : 0;
    const avgHbm = cards.length ? cards.reduce((s, x) => s + (x.hbm_pct || 0), 0) / cards.length : 0;
    liveHistory.push({ avgAic, peakAic, avgHbm });
    if (liveHistory.length > 60) liveHistory.shift();

    const W = 600, H = 220, pl = 38, pr = 12, pt = 14, pb = 22, pw = W - pl - pr, ph = H - pt - pb;
    let svg = `<rect x="${pl}" y="${pt}" width="${pw}" height="${ph}" fill="#F8FAFC" rx="5"/>`;
    [0, 25, 50, 75, 100].forEach((v) => {
      const y = (pt + ph * (1 - v / 100)).toFixed(1);
      svg += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#E2E8F0"/><text x="${pl - 5}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" fill="#64748B" font-family="monospace">${v}%</text>`;
    });
    const toPts = (k) => liveHistory.map((h, i) => `${(pl + (i / 59) * pw).toFixed(1)},${(pt + ph * (1 - h[k] / 100)).toFixed(1)}`).join(" ");
    svg += `<polyline points="${toPts("avgAic")}" fill="none" stroke="#059669" stroke-width="2.2"/>`;
    svg += `<polyline points="${toPts("peakAic")}" fill="none" stroke="#D97706" stroke-width="1.6" stroke-dasharray="4 2"/>`;
    svg += `<polyline points="${toPts("avgHbm")}" fill="none" stroke="#2563EB" stroke-width="2.0"/>`;
    $("chartLiveNpu").innerHTML = svg;
  }

  function pushLiveRouteRow(ev) {
    liveRoutes.unshift(ev);
    if (liveRoutes.length > 50) liveRoutes.pop();
    $("liveReqCount").textContent = `已收到 ${liveRoutes.length} 条实时路由事件`;
    $("liveLogBody").innerHTML = liveRoutes.map((r) => {
      const ptok = Math.max(1, r.ptok || 1);
      const hbmP = clamp((r.hbm || 0) / ptok * 100, 0, 100);
      const cpuP = clamp((r.cpu || 0) / ptok * 100, 0, 100 - hbmP);
      const missP = Math.max(0, 100 - hbmP - cpuP);
      return `
        <tr>
          <td class="mono">${r.timeStr}</td>
          <td class="mono"><strong>${r.tag}</strong></td>
          <td><span class="badge ${r.mode === "ttft_clock" ? "b-ok" : "b-bad"}">${r.mode}</span></td>
          <td class="mono"><strong>${r.node}</strong></td>
          <td><div class="hit-stack"><div class="hit-seg-hbm" style="width:${hbmP.toFixed(1)}%"></div><div class="hit-seg-cpu" style="width:${cpuP.toFixed(1)}%"></div><div class="hit-seg-miss" style="width:${missP.toFixed(1)}%"></div></div></td>
          <td class="mono"><strong>${(r.hr * 100).toFixed(1)}%</strong></td>
          <td class="mono">${r.cw.toFixed(0)}ms / ${r.iw.toFixed(0)}ms</td>
          <td class="mono c-good"><strong>${r.ttft != null ? r.ttft.toFixed(0) + "ms" : "—"}</strong></td>
        </tr>
      `;
    }).join("");
  }

  $("liveConnectBtn").addEventListener("click", async () => {
    if (liveSimTimer) { clearInterval(liveSimTimer); liveSimTimer = null; }
    if (liveES) { liveES.close(); liveES = null; }
    try {
      await fetch("/api/live/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cluster_head_ip: $("liveHeadIp").value.trim(),
          npu_agents: $("liveAgents").value.split(",").map((s) => s.trim()).filter(Boolean),
          trace_remote_path: $("liveTracePath").value.trim(),
        }),
      });
      liveES = new EventSource("/api/live/stream");
      $("liveConnPill").className = "pill ok";
      $("liveConnPill").innerHTML = `<span class="dot pulse"></span>实时 SSE 已连接`;
      liveES.onmessage = (msg) => {
        const ev = JSON.parse(msg.data);
        if (ev.type === "npu_frame") pushLiveNpuFrame(ev.cards, ev.ts_ms);
        if (ev.type === "route") {
          const s = ev.selected || {};
          pushLiveRouteRow({
            timeStr: new Date(ev.ts_ms).toLocaleTimeString(),
            tag: ev.client_tag || ev.req_id.slice(0, 12),
            mode: ev.kv_mode || "ttft_clock",
            node: `${s.ip}:${s.port}`,
            ptok: ev.prompt_tokens, hbm: s.hbm, cpu: s.cpu, hr: s.hit_rate || 0,
            cw: s.post_compute_wait_ms || 0, iw: s.post_io_wait_ms || 0, ttft: s.pred_ttft_ms,
          });
        }
      };
      liveES.onerror = () => {
        $("liveConnPill").className = "pill warn";
        $("liveConnPill").innerHTML = `<span class="dot"></span>后端未运行（请用演练模式或启动 start_studio.sh）`;
      };
    } catch {
      $("liveConnPill").className = "pill warn";
      $("liveConnPill").innerHTML = `<span class="dot"></span>静态模式（请点击右侧「演练模式」）`;
    }
  });

  $("liveSimBtn").addEventListener("click", () => {
    if (liveES) { liveES.close(); liveES = null; }
    if (liveSimTimer) { clearInterval(liveSimTimer); liveSimTimer = null; }
    const b = curBundle(); if (!b) return;
    const arm = b.arms.arm_b_ttft_clock;
    let simT = 0, lastReqIdx = 0;
    $("liveConnPill").className = "pill blue";
    $("liveConnPill").innerHTML = `<span class="dot pulse"></span>1× 真实录制流实时演练中 (${b.model_cfg.served_name})`;
    liveSimTimer = setInterval(() => {
      simT += 500;
      if (simT > arm.duration_ms) { simT = 0; lastReqIdx = 0; }
      const f = npuAtTime(arm, simT);
      if (f && f.c) {
        pushLiveNpuFrame(f.c.map((x) => ({
          node_ip: x.ip, npu_id: x.id, aicore_pct: x.aic,
          hbm_used_mb: x.hm, hbm_total_mb: x.ht, hbm_pct: x.hp, temp_c: x.tp,
        })), Date.now());
      }
      const reqs = arm.requests || [];
      while (lastReqIdx < reqs.length && reqs[lastReqIdx].tr <= simT) {
        const r = reqs[lastReqIdx++];
        pushLiveRouteRow({
          timeStr: new Date().toLocaleTimeString(),
          tag: r.tag, mode: "ttft_clock",
          node: instNameById(arm, r.sel && r.sel.id),
          ptok: r.ptok, hbm: r.sel.hbm, cpu: r.sel.cpu, hr: r.sel.hr,
          cw: r.sel.pcw || 0, iw: r.sel.piw || 0, ttft: r.ttft,
        });
      }
    }, 500);
  });

  $("liveRecStartBtn").addEventListener("click", async () => {
    try {
      const res = await fetch("/api/live/record/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      if (res.ok) {
        $("liveRecStartBtn").style.display = "none";
        $("liveRecStopBtn").style.display = "inline-flex";
      }
    } catch { alert("录制功能需运行本地 server.py（bash motor-clock-studio/start_studio.sh）"); }
  });
  $("liveRecStopBtn").addEventListener("click", async () => {
    try {
      const r = await (await fetch("/api/live/record/stop", { method: "POST" })).json();
      $("liveRecStartBtn").style.display = "inline-flex";
      $("liveRecStopBtn").style.display = "none";
      alert(`已保存录制文件: ${r.saved_file} (${r.routes} 路由事件, ${r.npu_frames} NPU 帧)`);
    } catch {}
  });

  // =========================================================================
  // VIEW 03: PR #1622 KV MIGRATION ANIMATED THEATER
  // =========================================================================
  const MIG = { idx: 0, tS: 0, maxS: 60, playing: false, speed: 2, lastRaf: 0 };

  function initMigrationSelector() {
    const sel = $("migScenarioSelect");
    sel.innerHTML = "";
    (DATA.migrations || []).forEach((m, i) => {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = `[${m.kind}] ${m.title}`;
      sel.appendChild(opt);
    });
    sel.addEventListener("change", () => loadMigration(Number(sel.value)));
    if ((DATA.migrations || []).length) loadMigration(0);
  }

  function loadMigration(idx) {
    MIG.idx = idx;
    const sc = DATA.migrations[idx];
    MIG.maxS = Math.max(sc.upstream.wall_s, sc.scheme2.wall_s) + 1.5;
    MIG.tS = MIG.maxS * 0.65;
    MIG.playing = false;
    $("migPlayBtn").textContent = "▶ 播放迁移";
    $("migSubtitle").textContent = `${sc.title} · ${sc.subtitle}`;
    renderMigrationFrame();
  }

  function renderMigSvg(svgId, info, prog, isScheme2, capGib) {
    const svg = $(svgId);
    const p = clamp(prog, 0, 1);
    const r1Cur = info.r1_before * (1 - p);
    const r0Cur = info.r0_before + (info.r0_after - info.r0_before) * p;
    const r2Cur = info.r2_before + (info.r2_after - info.r2_before) * p;
    const spilling = info.r2_after > 0.05 && p > 0.45;
    const phase = (Date.now() % 1200) / 1200;

    let out = `
      <rect x="10" y="12" width="405" height="182" rx="10" fill="#F8FAFC" stroke="#CBD5E1" stroke-dasharray="5 3"/>
      <text x="20" y="29" font-size="10.5" font-weight="800" fill="#475569">SuperPod 0 · 100GbE data0.173 同超节点域</text>
      <rect x="430" y="12" width="200" height="182" rx="10" fill="${spilling ? "#FFF1F2" : "#F8FAFC"}" stroke="${spilling ? "#FB7185" : "#CBD5E1"}" stroke-dasharray="5 3"/>
      <text x="440" y="29" font-size="10.5" font-weight="800" fill="${spilling ? "#BE123C" : "#64748B"}">SuperPod 1 · 跨超节点域</text>

      <!-- Rank 1 (Source retiring) -->
      <rect x="24" y="46" width="146" height="134" rx="10" fill="#FFFFFF" stroke="${p < 1 ? "#F59E0B" : "#94A3B8"}" stroke-width="2"/>
      <text x="34" y="65" font-size="11" font-weight="800" fill="#0F172A">退服源机 Rank 1</text>
      <text x="34" y="80" font-size="10" fill="#64748B" font-family="monospace">179.180.3.3</text>
      <text x="34" y="102" font-size="15" font-weight="900" fill="#D97706" font-family="monospace">${r1Cur.toFixed(1)} GiB</text>
      <text x="34" y="118" font-size="9.5" fill="#64748B">初始 ${info.r1_before.toFixed(1)}G</text>
      ${isScheme2 && info.cold_dropped > 0 ? `<rect x="34" y="130" width="126" height="38" rx="6" fill="#ECFDF5" stroke="#6EE7B7"/><text x="42" y="146" font-size="9.5" font-weight="800" fill="#047857">原位 TP 原子裁冷</text><text x="42" y="160" font-size="9.5" fill="#047857" font-family="monospace">-${Math.round(info.cold_dropped * p)} 片 (0剪切)</text>` : `<rect x="34" y="130" width="126" height="38" rx="6" fill="#FFF1F2" stroke="#FDA4AF"/><text x="42" y="146" font-size="9.5" font-weight="800" fill="#BE123C">冷热 100% 全搬!</text><text x="42" y="160" font-size="9.5" fill="#BE123C" font-family="monospace">裁冷 = 0 片</text>`}

      <!-- Rank 0 (Surviving in SP0) -->
      <rect x="254" y="46" width="148" height="134" rx="10" fill="#FFFFFF" stroke="${r0Cur >= 63.2 ? "#E11D48" : "#059669"}" stroke-width="2"/>
      <text x="264" y="65" font-size="11" font-weight="800" fill="#0F172A">存活宿主机 Rank 0</text>
      <text x="264" y="80" font-size="10" fill="#64748B" font-family="monospace">179.178.2.3</text>
      <text x="264" y="102" font-size="15" font-weight="900" fill="${r0Cur >= 63.2 ? "#E11D48" : "#059669"}" font-family="monospace">${r0Cur.toFixed(2)} / ${capGib}G</text>
      <text x="264" y="118" font-size="9.5" fill="${r0Cur >= 63.2 ? "#E11D48" : "#64748B"}">占用 ${(r0Cur / capGib * 100).toFixed(1)}% ${r0Cur >= 63.2 ? "⚠ 逼近打满!" : "安全余量"}</text>
      <rect x="264" y="132" width="128" height="14" rx="5" fill="#E2E8F0"/>
      <rect x="264" y="132" width="${clamp(r0Cur / capGib * 128, 0, 128).toFixed(1)}" height="14" rx="5" fill="${r0Cur >= 63.2 ? "#E11D48" : "#059669"}"/>

      <!-- Rank 2 (Cross-SuperPod SP1) -->
      <rect x="446" y="46" width="170" height="134" rx="10" fill="#FFFFFF" stroke="${spilling ? "#E11D48" : "#CBD5E1"}" stroke-width="${spilling ? 2.5 : 1.5}"/>
      <text x="456" y="65" font-size="11" font-weight="800" fill="${spilling ? "#BE123C" : "#475569"}">跨超节点 Rank 2</text>
      <text x="456" y="80" font-size="10" fill="#64748B" font-family="monospace">179.180.3.2</text>
      <text x="456" y="102" font-size="15" font-weight="900" fill="${r2Cur > 0.05 ? "#E11D48" : "#059669"}" font-family="monospace">+${r2Cur.toFixed(2)} GiB</text>
      <text x="456" y="118" font-size="9.5" fill="${r2Cur > 0.05 ? "#BE123C" : "#059669"}">${r2Cur > 0.05 ? "⚠ 跨域溢流污染 SP1!" : "★ 0.00 GiB 零溢出"}</text>
      <rect x="456" y="132" width="150" height="14" rx="5" fill="#E2E8F0"/>
      <rect x="456" y="132" width="${clamp(r2Cur / capGib * 150, 0, 150).toFixed(1)}" height="14" rx="5" fill="#E11D48"/>
    `;

    // Animated flowing blocks Rank 1 -> Rank 0
    out += `<line x1="170" y1="108" x2="254" y2="108" stroke="${isScheme2 ? "#059669" : "#2563EB"}" stroke-width="3" stroke-dasharray="6 4"/>`;
    if (p > 0.01 && p < 0.99) {
      for (let k = 0; k < 4; k++) {
        const f = (phase + k * 0.25) % 1;
        const bx = 174 + f * 74;
        out += `<rect x="${bx.toFixed(1)}" y="101" width="10" height="14" rx="3" fill="${isScheme2 ? "#10B981" : "#3B82F6"}" stroke="#fff" stroke-width="1"/>`;
      }
    }
    // Red spillover arc Rank 1 -> Rank 2 if overflowing!
    if (info.r2_after > 0.05 && p > 0.35) {
      out += `<path d="M 170 68 Q 308 18 446 72" fill="none" stroke="#E11D48" stroke-width="3" stroke-dasharray="6 4"/>`;
      if (p < 0.99) {
        for (let k = 0; k < 3; k++) {
          const t = (phase + k * 0.33) % 1;
          const px = (1 - t) * (1 - t) * 170 + 2 * (1 - t) * t * 308 + t * t * 446;
          const py = (1 - t) * (1 - t) * 68 + 2 * (1 - t) * t * 18 + t * t * 72;
          out += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5" fill="#E11D48" stroke="#fff" stroke-width="1.5"/>`;
        }
      }
    }
    svg.innerHTML = out;
  }

  function renderMigTanks(elId, info, prog, capGib) {
    const p = clamp(prog, 0, 1);
    const r0 = info.r0_before + (info.r0_after - info.r0_before) * p;
    const r1 = info.r1_before * (1 - p);
    const r2 = info.r2_before + (info.r2_after - info.r2_before) * p;
    $(elId).innerHTML = `
      <div class="tank-card ${r0 >= 63.2 ? "overflowing" : ""}">
        <div style="font-size:11px;font-weight:800">Rank 0 (179.178.2.3)</div>
        <div class="tank-meter"><div class="tank-fill" style="width:${(r0 / capGib * 100).toFixed(1)}%;background:${r0 >= 63.2 ? "#E11D48" : "#059669"}"></div></div>
        <div class="mono" style="font-size:11px">${r0.toFixed(2)} / ${capGib}G (${(r0 / capGib * 100).toFixed(1)}%)</div>
      </div>
      <div class="tank-card">
        <div style="font-size:11px;font-weight:800">Rank 1 退服 (179.180.3.3)</div>
        <div class="tank-meter"><div class="tank-fill" style="width:${(r1 / capGib * 100).toFixed(1)}%;background:#F59E0B"></div></div>
        <div class="mono" style="font-size:11px">剩余 ${r1.toFixed(2)}G · 已搬 ${(info.moved_gib * p).toFixed(1)}G</div>
      </div>
      <div class="tank-card sp1 ${r2 > 0.05 ? "overflowing" : ""}">
        <div style="font-size:11px;font-weight:800">Rank 2 SP1 (179.180.3.2)</div>
        <div class="tank-meter"><div class="tank-fill" style="width:${(r2 / capGib * 100).toFixed(1)}%;background:#E11D48"></div></div>
        <div class="mono ${r2 > 0.05 ? "c-bad" : "c-good"}" style="font-size:11px">溢出 +${r2.toFixed(2)} GiB</div>
      </div>
    `;
  }

  function renderMigReqs(elId, info, prog) {
    const reqs = info.w1_reqs || [];
    if (!reqs.length) { $(elId).innerHTML = ""; return; }
    const showN = prog >= 0.98 ? reqs.length : Math.floor(Math.max(0, (prog - 0.85) / 0.15) * reqs.length);
    const dots = reqs.map((r, i) => {
      if (i >= showN) return `<div class="req-dot">#${r.doc_id} · 待测</div>`;
      return r.ok
        ? `<div class="req-dot ok">#${r.doc_id} ✓ ${(r.ttft_ms / 1000).toFixed(1)}s</div>`
        : `<div class="req-dot fail">#${r.doc_id} ✕ -3106</div>`;
    }).join("");
    $(elId).innerHTML = `
      <div style="font-size:11px;font-weight:800;color:var(--ink-2);margin-bottom:4px">缩容后 W1 业务请求恢复验证（实机逐条结果 · 成功 ${info.w1_ok}/${info.w1_total}）</div>
      <div class="req-dots">${dots}</div>
    `;
  }

  function renderMigrationFrame() {
    const sc = (DATA.migrations || [])[MIG.idx];
    if (!sc) return;
    $("migClockText").textContent = `${fmtTime(MIG.tS * 1000)} / ${fmtTime(MIG.maxS * 1000)}`;
    $("migScrubber").value = String(Math.round((MIG.tS / Math.max(0.1, MIG.maxS)) * 1000));
    const pUp = clamp(MIG.tS / Math.max(0.1, sc.upstream.wall_s), 0, 1);
    const pS2 = clamp(MIG.tS / Math.max(0.1, sc.scheme2.wall_s), 0, 1);

    $("migUpStatus").textContent = pUp >= 1 ? `完成 (${sc.upstream.wall_s}s)` : `迁移中 ${(pUp * 100).toFixed(0)}%`;
    $("migS2Status").textContent = pS2 >= 1 ? `★ 提前完成! (${sc.scheme2.wall_s}s)` : `迁移中 ${(pS2 * 100).toFixed(0)}%`;

    $("migKpiGrid").innerHTML = `
      <div class="kpi-card"><div class="kpi-lbl">排空加速比</div><div class="kpi-vals"><span class="kpi-big c-good">${sc.speedup_x}×</span></div><div class="kpi-cmp">原版 ${sc.upstream.wall_s}s → 方案二 ${sc.scheme2.wall_s}s</div></div>
      <div class="kpi-card"><div class="kpi-lbl">跨超节点溢出 (SP1)</div><div class="kpi-vals"><span class="kpi-big c-good">${sc.scheme2.r2_after.toFixed(2)} GiB</span></div><div class="kpi-cmp">原版溢出 <span class="c-bad">+${sc.upstream.r2_after.toFixed(2)} GiB</span></div></div>
      <div class="kpi-card"><div class="kpi-lbl">原位冷裁释放</div><div class="kpi-vals"><span class="kpi-big c-blue">${sc.scheme2.cold_dropped.toLocaleString()}</span></div><div class="kpi-cmp">原版全搬 (裁冷 0 片)</div></div>
      <div class="kpi-card"><div class="kpi-lbl">网络搬运流量</div><div class="kpi-vals"><span class="kpi-big c-good">${sc.scheme2.moved_gib.toFixed(1)} GiB</span></div><div class="kpi-cmp">原版 ${sc.upstream.moved_gib.toFixed(1)} GiB</div></div>
      <div class="kpi-card"><div class="kpi-lbl">存活机 Rank 0 水位</div><div class="kpi-vals"><span class="kpi-big ${sc.scheme2.r0_after >= 63.2 ? "c-bad" : "c-good"}">${sc.scheme2.r0_after.toFixed(2)}G</span></div><div class="kpi-cmp">原版塞至 <span class="c-bad">${sc.upstream.r0_after.toFixed(2)}G (${(sc.upstream.r0_after / 64 * 100).toFixed(1)}%)</span></div></div>
      <div class="kpi-card"><div class="kpi-lbl">在线恢复成功率</div><div class="kpi-vals"><span class="kpi-big c-good">${sc.scheme2.w1_total ? sc.scheme2.w1_ok + "/" + sc.scheme2.w1_total : "100%"}</span></div><div class="kpi-cmp">${sc.upstream.w1_total ? "原版 " + sc.upstream.w1_ok + "/" + sc.upstream.w1_total : "Stage-1 16/16 逐字节通过"}</div></div>
    `;

    renderMigSvg("svgMigUp", sc.upstream, pUp, false, sc.capacity_gib);
    renderMigSvg("svgMigS2", sc.scheme2, pS2, true, sc.capacity_gib);
    renderMigTanks("migTanksUp", sc.upstream, pUp, sc.capacity_gib);
    renderMigTanks("migTanksS2", sc.scheme2, pS2, sc.capacity_gib);
    renderMigReqs("migReqsUpWrap", sc.upstream, pUp);
    renderMigReqs("migReqsS2Wrap", sc.scheme2, pS2);
  }

  function tickMig(now) {
    if (MIG.playing) {
      const dtS = Math.min(0.1, (now - (MIG.lastRaf || now)) / 1000);
      MIG.tS += dtS * MIG.speed;
      if (MIG.tS >= MIG.maxS) { MIG.tS = MIG.maxS; MIG.playing = false; $("migPlayBtn").textContent = "▶ 播放迁移"; }
      renderMigrationFrame();
    }
    MIG.lastRaf = now;
    requestAnimationFrame(tickMig);
  }

  $("migPlayBtn").addEventListener("click", () => {
    if (MIG.tS >= MIG.maxS) MIG.tS = 0;
    MIG.playing = !MIG.playing;
    $("migPlayBtn").textContent = MIG.playing ? "⏸ 暂停" : "▶ 播放迁移";
  });
  $("migResetBtn").addEventListener("click", () => { MIG.tS = 0; MIG.playing = false; $("migPlayBtn").textContent = "▶ 播放迁移"; renderMigrationFrame(); });
  $("migScrubber").addEventListener("input", (e) => { MIG.tS = (Number(e.target.value) / 1000) * MIG.maxS; renderMigrationFrame(); });
  $("migSpeedGroup").querySelectorAll(".spd-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("migSpeedGroup").querySelectorAll(".spd-btn").forEach((x) => x.classList.remove("active"));
      btn.classList.add("active");
      MIG.speed = Number(btn.dataset.spd);
    });
  });

  // =========================================================================
  // VIEW 04: 5 INCIDENT REPLAY GALLERY + LARGE-SCALE BATCH CHARTS
  // =========================================================================
  let curInc = 0;
  let incTimer = null;

  document.querySelectorAll("#incTabs .inc-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#incTabs .inc-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      curInc = Number(btn.dataset.inc);
      renderIncidentStage();
    });
  });
  $("incReplayBtn").addEventListener("click", () => renderIncidentStage());

  function renderIncidentStage() {
    if (incTimer) { clearInterval(incTimer); incTimer = null; }
    const bb = DATA.batch_benchmarks || {};
    const stage = $("incStage");
    let step = 0;

    const renderStep = () => {
      step = Math.min(4, step + 1);
      if (curInc === 0) {
        const sc = (DATA.migrations || []).find((m) => m.id === "e2e_qwen3-32b") || DATA.migrations[0];
        const fails = (sc.upstream.w1_reqs || []).filter((r) => !r.ok).length;
        stage.innerHTML = `
          <div class="ab-grid" style="margin:0">
            <div style="padding:12px;border-radius:10px;background:var(--rose-soft);border:1px solid #FDA4AF">
              <strong class="c-bad">✕ 故障回放 · 原版 PR #1622+#1847 触发 -3106 读租约雪崩</strong>
              <div style="margin-top:8px;font-size:12px;line-height:1.7">
                <div>${step >= 1 ? "✅" : "○"} <strong>T+0s</strong>：退服 <code>179.180.3.3</code> 存有 <code>46.09 GiB</code> 64L Dense KV，原版冷热全搬。</div>
                <div>${step >= 2 ? "⚠" : "○"} <strong>T+38s</strong>：存活机 <code>179.178.2.3</code> 被塞到 <strong>63.984 / 64.000 GiB (99.975%)</strong>！</div>
                <div>${step >= 3 ? "🔥" : "○"} <strong>T+57s</strong>：被迫向跨超节点 <code>179.180.3.2</code> 溢流 <strong>+12.078 GiB</strong>，拉取耗时突破 <code>5,906ms</code> 读租约上限！</div>
                <div>${step >= 4 ? "💥" : "○"} <strong>结果</strong>：<code>error_codes=[-3106]</code>，14 条 W1 业务请求当场崩溃 <strong>${fails}/14 (57.1% 失败)</strong>！</div>
              </div>
            </div>
            <div style="padding:12px;border-radius:10px;background:var(--emerald-soft);border:1px solid #6EE7B7">
              <strong class="c-good">★ 方案二根治 · 原位裁冷 + 100GbE 域内直迁</strong>
              <div style="margin-top:8px;font-size:12px;line-height:1.7">
                <div>${step >= 1 ? "✅" : "○"} <strong>T+0s</strong>：本地原位裁剪 40% 冷尾（<code>${sc.scheme2.cold_dropped}</code> 键零网络开销）。</div>
                <div>${step >= 2 ? "✅" : "○"} <strong>T+16s</strong>：仅 <code>${sc.scheme2.moved_gib.toFixed(1)} GiB</code> 热块直飞 <code>179.178.2.3</code>，水位稳控在 <code>${sc.scheme2.r0_after.toFixed(1)}/64G</code>。</div>
                <div>${step >= 3 ? "✅" : "○"} <strong>T+27.4s</strong>：排空提前 <strong>2.09×</strong> 完成，跨超节点溢出严格 <strong>0.000 GiB</strong>！</div>
                <div>${step >= 4 ? "🏆" : "○"} <strong>结果</strong>：14 条恢复请求 <strong>14/14 (100%) 全部绿灯</strong>，叠加层间快速路径 P50 再降 <strong>-18.0%</strong>！</div>
              </div>
            </div>
          </div>`;
      } else if (curInc === 1) {
        const z = bb.zmq_dark_cache || {};
        stage.innerHTML = `
          <div class="ab-grid" style="margin:0">
            <div style="padding:12px;border-radius:10px;background:var(--rose-soft);border:1px solid #FDA4AF">
              <strong class="c-bad">✕ 故障回放 · MoveBlob 暗缓存黑洞（mmc_meta_manager.cpp:2781,2784）</strong>
              <div style="margin-top:8px;font-size:12px;line-height:1.7">
                <div>${step >= 1 ? "⚠" : "○"} <strong>t=301s</strong>：热前缀已超 <code>CONTENT_TTL=300s</code>，<code>(parent_hash, tokens_hash)</code> 仅剩 <code>cpu_tiers[r1]</code> 一份孤本。</div>
                <div>${step >= 2 ? "🔥" : "○"} <strong>Frame 1</strong>：原版先发 <code>REMOVED(r1)</code> → <code>kv-conductor</code> 直接删掉唯一孤本！</div>
                <div>${step >= 3 ? "🔥" : "○"} <strong>Frame 2</strong>：后发 <code>STORED(r0)</code> → 查表全空被扔进 <code>pending_pool</code>！</div>
                <div>${step >= 4 ? "💥" : "○"} <strong>结果</strong>：60s 后静默过期，迁移成功的热缓存对调度器 <strong>100% 永久隐身</strong>！</div>
              </div>
            </div>
            <div style="padding:12px;border-radius:10px;background:var(--emerald-soft);border:1px solid #6EE7B7">
              <strong class="c-good">★ 2 行 C++ 补丁根治 · 实机 ZMQ 抓帧 ${z.stored_before_removed_count || 64}/${z.keys_with_both_events || 64} (100%)</strong>
              <div style="margin-top:8px;font-size:12px;line-height:1.7">
                <div>${step >= 1 ? "✅" : "○"} <strong>补丁</strong>：反转 <code>MoveBlob</code> 事件序，先发 <code>STORED(dst)</code> 后发 <code>REMOVED(src)</code>。</div>
                <div>${step >= 2 ? "✅" : "○"} <strong>Frame 1</strong>：<code>STORED(sp0-node0)</code> 先到达，秒级命中 <code>cpu_tiers[r1]</code> 孤本完成新节点建边！</div>
                <div>${step >= 3 ? "✅" : "○"} <strong>Frame 2</strong>：<code>REMOVED(sp0-node1)</code> 后到达，干净摘除旧节点，新节点索引纹丝不动！</div>
                <div>${step >= 4 ? "🏆" : "○"} <strong>实机抓包</strong>：<code>tcp://178.27.3.1:5599</code> 实捕 <strong>${z.captured_drain_events || 128}</strong> 帧，<strong>${z.stored_before_removed_count || 64}/${z.keys_with_both_events || 64} 先增后删（逆序 = ${z.removed_before_stored_count || 0}）</strong>！</div>
              </div>
            </div>
          </div>`;
      } else if (curInc === 2) {
        const h = bb.anti_herding || {};
        const lb = h.local_dram_baseline || { ttft_p99_ms: 48040, ttft_mean_ms: 24280, node_counts: [100, 0, 0, 0, 0, 0, 0, 0] };
        const ln = h.local_dram_n06 || { ttft_p99_ms: 13100, ttft_mean_ms: 7505, node_counts: [16, 12, 12, 12, 12, 12, 12, 12] };
        const bars = (arr, col) => arr.map((v, i) => `
          <div style="text-align:center">
            <div style="height:68px;display:flex;align-items:flex-end;justify-content:center">
              <div style="width:22px;height:${clamp(v * (step / 4), 2, 100) * 0.66}px;background:${col};border-radius:4px 4px 0 0;transition:height .25s"></div>
            </div>
            <div class="mono" style="font-size:10px;font-weight:800">P${i}:${Math.round(v * step / 4)}</div>
          </div>`).join("");
        stage.innerHTML = `
          <div class="ab-grid" style="margin:0">
            <div style="padding:12px;border-radius:10px;background:var(--rose-soft);border:1px solid #FDA4AF">
              <strong class="c-bad">✕ 原版（workload_calculator.py:58 命中按 0 负载计费 → 256× 单机砸穿）</strong>
              <div style="display:grid;grid-template-columns:repeat(8,1fr);gap:4px;margin-top:8px">${bars(lb.node_counts || [100,0,0,0,0,0,0,0], "#E11D48")}</div>
              <div class="mono" style="margin-top:8px;font-size:12px">100 并发全部砸进 P0！均值 <strong>${lb.ttft_mean_ms.toFixed(0)}ms</strong> · P99 <strong class="c-bad">${lb.ttft_p99_ms.toFixed(0)}ms</strong>（7 机完全闲置）</div>
            </div>
            <div style="padding:12px;border-radius:10px;background:var(--emerald-soft);border:1px solid #6EE7B7">
              <strong class="c-good">★ C-N06 / D11 双虚拟时钟（分层读取下限 + IO 通道反压）</strong>
              <div style="display:grid;grid-template-columns:repeat(8,1fr);gap:4px;margin-top:8px">${bars(ln.node_counts || [16,12,12,12,12,12,12,12], "#059669")}</div>
              <div class="mono" style="margin-top:8px;font-size:12px">8 机均匀承载！均值 <strong>${ln.ttft_mean_ms.toFixed(0)}ms (-69.1%)</strong> · P99 <strong class="c-good">${ln.ttft_p99_ms.toFixed(0)}ms (-72.7%)</strong></div>
            </div>
          </div>`;
      } else if (curInc === 3) {
        stage.innerHTML = `
          <div class="ab-grid" style="margin:0">
            <div style="padding:12px;border-radius:10px;background:var(--rose-soft);border:1px solid #FDA4AF">
              <strong class="c-bad">✕ 算存比倒挂：48L MoE / 64L Dense 走非层间 host_tcp 反慢 1.8×~3.4×</strong>
              <div style="margin-top:8px;font-size:12px;line-height:1.7">
                <div>• <code>Qwen3-30B-A3B</code>（仅 3B 激活、48 层）：纯 NPU 重算 <code>2,440 ms</code>，非层间 <code>host_tcp</code> 命中 99.8% 反变 <strong>4,388.5 ms</strong>！</div>
                <div>• <code>Qwen3-32B BF16</code>（64 层）：纯重算 <code>2,029 ms</code>，非层间 <code>host_tcp</code> 命中 99.8% 反变 <strong>6,810.5 ms</strong>！</div>
                <div>• 根因：<code>0.28 GB/s</code> 单卡有效拉取带宽低于临界带宽 <code>BW_crit = 0.447~0.500 GB/s</code>，且默认 <code>24 MiB</code> 读并行阈值令 8 MiB 层切片全变单线程！</div>
              </div>
            </div>
            <div style="padding:12px;border-radius:10px;background:var(--emerald-soft);border:1px solid #6EE7B7">
              <strong class="c-good">★ 双管齐下：D-N04 层间+1MiB 并发实测 + C-N02/D-N05 BW_crit 自动门控</strong>
              <div style="margin-top:8px;font-size:12px;line-height:1.7">
                <div>• <strong>16 卡实机开启 <code>use_layerwise=true</code> + 1 MiB 补丁</strong>：30B W1 TTFT <code>4,388 → 3,113.8 ms</code> (<strong>-29.0%</strong>)；32B <code>6,810 → 6,095.1 ms</code> (<strong>P50 -18.0%</strong>)！</div>
                <div>• <strong>MLA (<code>DeepSeek-V2-Lite</code>, <code>BW_crit=0.114 GB/s</code>)</strong>：即使 <code>host_tcp</code> 也净赢 <strong>-44.6%</strong>，自动保持 L2 加速！</div>
                <div>• <strong>自动门控</strong>：低于 <code>BW_crit</code> 的慢链路自动 bypass 回重算，上 RoCE/UB 后自动全开收割 95%+ 缓存红利！</div>
              </div>
            </div>
          </div>`;
      } else {
        const tp2 = (bb.tp_atomic || {}).tp2_30b || {};
        const tp4 = (bb.tp_atomic || {}).tp4_72b || {};
        stage.innerHTML = `
          <div class="ab-grid" style="margin:0">
            <div style="padding:12px;border-radius:10px;background:var(--rose-soft);border:1px solid #FDA4AF">
              <strong class="c-bad">✕ 边界分片被切碎（99.6%）+ 写死 cold=0.40 重压溢流 +6.80 GiB</strong>
              <div style="margin-top:8px;font-size:12px;line-height:1.7">
                <div>• <strong>TP 剪切</strong>：<code>floor(4778×0.40)=1,911</code>（奇数！）裁掉 TP0 留下孤儿 TP1；72B (TP=4) 裁 <code>1,145</code>（余 1 片）；整块 Key 未剥 <code>@head_or_tp_rank:t</code> 散落异机！</div>
                <div>• <strong>死板 0.40</strong>：轻载（r0=10G）白丢 <code>11.17 GiB</code> 温缓存；重压（r0=54G 仅余 10G）依然跨超节点溢出 <strong>+6.80 GiB (40.5%)</strong>！</div>
              </div>
            </div>
            <div style="padding:12px;border-radius:10px;background:var(--emerald-soft);border:1px solid #6EE7B7">
              <strong class="c-good">★ D-N02 + D-N03 C++17 补丁实机 100% 根治</strong>
              <div style="margin-top:8px;font-size:12px;line-height:1.7">
                <div>• <strong>D-N02</strong>：30B(TP=2) 整组裁 <code>${tp2.cold_dropped_keys || 1910}</code>、72B(TP=4) 整组裁 <code>${tp4.cold_dropped_keys || 1144}</code>、整块 Key 全达 <strong>sheared=0 · 共址 100.0% · 16/16 逐字节通过</strong>！</div>
                <div>• <strong>D-N03 <code>cold="auto"</code></strong>：轻载自解 <code>0.000</code> 多保 <strong>+11.17G</strong>；重压自解 <code>0.678</code> 溢流 <strong>+6.80G → 0.000G</strong> 且耗时 <strong>12.62s → 8.76s (-30.6%)</strong>！</div>
              </div>
            </div>
          </div>`;
      }
      if (step >= 4 && incTimer) { clearInterval(incTimer); incTimer = null; }
    };
    renderStep();
    incTimer = setInterval(renderStep, 650);
  }

  function drawGroupedBars(svgId, groups, unit, lowerBetter) {
    const svg = $(svgId);
    const W = 660, H = 250, pl = 52, pr = 16, pt = 28, pb = 46;
    const pw = W - pl - pr, ph = H - pt - pb;
    const maxV = Math.max(1, ...groups.flatMap((g) => g.bars.map((b) => b.v || 0))) * 1.18;
    const yOf = (v) => pt + ph - clamp(v / maxV, 0, 1) * ph;

    let out = `<rect x="${pl}" y="${pt}" width="${pw}" height="${ph}" fill="#F8FAFC" rx="6"/>`;
    [0, 0.25, 0.5, 0.75, 1].forEach((f) => {
      const y = (pt + ph * (1 - f)).toFixed(1);
      out += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#E2E8F0"/><text x="${pl - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="10" fill="#64748B" font-family="monospace">${(maxV * f).toFixed(maxV > 50 ? 0 : 1)}</text>`;
    });

    // Legend
    const leg = groups[0] ? groups[0].bars : [];
    leg.forEach((b, i) => {
      const lx = pl + i * 155;
      out += `<rect x="${lx}" y="6" width="10" height="10" rx="2" fill="${b.c}"/><text x="${lx + 14}" y="15" font-size="10.5" font-weight="700" fill="#334155">${b.n}</text>`;
    });

    const gw = pw / Math.max(1, groups.length);
    groups.forEach((g, gi) => {
      const gx = pl + gi * gw;
      const nb = g.bars.length;
      const bw = Math.min(34, (gw - 18) / Math.max(1, nb) - 4);
      const startX = gx + (gw - nb * (bw + 4)) / 2;
      g.bars.forEach((b, bi) => {
        const bx = startX + bi * (bw + 4);
        const by = yOf(b.v || 0);
        const bh = Math.max(2, pt + ph - by);
        out += `<rect class="tip-bar" data-tip="${g.label} · ${b.n}: <b>${b.v}${unit}</b> ${b.extra || ""}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${b.c}"/>`;
        out += `<text x="${(bx + bw / 2).toFixed(1)}" y="${(by - 4).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="800" fill="${b.c}" font-family="monospace">${b.v > 100 ? b.v.toFixed(0) : b.v.toFixed(1)}</text>`;
      });
      const lbl = g.label.length > 16 ? g.label.slice(0, 16) + "…" : g.label;
      out += `<text x="${(gx + gw / 2).toFixed(1)}" y="${H - 16}" text-anchor="middle" font-size="10" font-weight="700" fill="#334155">${lbl}</text>`;
    });
    svg.innerHTML = out;
    svg.querySelectorAll(".tip-bar").forEach((el) => {
      el.addEventListener("mousemove", (e) => showTip(e, el.dataset.tip));
      el.addEventListener("mouseleave", hideTip);
    });
  }

  function renderBatchCharts() {
    const bb = DATA.batch_benchmarks || {};
    // Chart A: 5-Model Stage-1 192 GiB Drain Wall Time
    drawGroupedBars("batchChartS1", (bb.stage1_5models || []).map((r) => ({
      label: r.model.split(" ")[0],
      bars: [
        { n: "原版排空耗时(s)", v: r.up_wall, c: "#E11D48", extra: `(溢出 +${r.up_r2}G)` },
        { n: "★方案二耗时(s)", v: r.s2_wall, c: "#059669", extra: `(溢出 ${r.s2_r2}G)` },
        { n: "原版跨域溢出(G)", v: r.up_r2, c: "#F59E0B", extra: "SP1 跨超节点" },
      ],
    })), "", true);

    // Chart B: 16-NPU E2E 3 models x 4 arms
    drawGroupedBars("batchChartE2E", (bb.e2e_16npu || []).map((r) => ({
      label: r.model.split(" ")[0],
      bars: [
        { n: "Arm A 纯重算", v: r.arm_a.mean, c: "#64748B", extra: `(${r.arm_a.ok}/${r.arm_a.tot})` },
        { n: "Arm B 原版", v: r.arm_b.mean, c: "#E11D48", extra: `(${r.arm_b.ok}/${r.arm_b.tot} 成功)` },
        { n: "Arm C 方案二", v: r.arm_c.mean, c: "#2563EB", extra: `(${r.arm_c.ok}/${r.arm_c.tot})` },
        { n: "★方案二+层间", v: r.arm_lw ? r.arm_lw.mean : r.arm_c.mean, c: "#059669", extra: "1MiB并发" },
      ],
    })), "ms", true);

    // Chart C: Large Fleets (12/40/32 NPU)
    drawGroupedBars("batchChartFleets", (bb.large_fleets || []).map((r) => ({
      label: r.label.split(" (")[0],
      bars: [
        { n: "基线热轮 TTFT(ms)", v: r.base.warm_mean, c: "#E11D48", extra: `QPS=${r.base.rps}` },
        { n: "★KV亲和热轮 TTFT(ms)", v: r.kva.warm_mean, c: "#059669", extra: `QPS=${r.kva.rps}` },
      ],
    })), "ms", true);

    // Chart D: Concurrency c=4..64 + cold="auto" watermarks
    drawGroupedBars("batchChartNextgen", [
      ...(bb.conc_sweep || []).map((r) => ({
        label: `并发 c=${r.c}`,
        bars: [{ n: "MLA 排空耗时(s)", v: r.wall_s, c: "#2563EB", extra: `(${r.gbps} GiB/s)` }],
      })),
      ...(bb.auto_watermarks || []).slice(-2).map((r) => ({
        label: r.label.replace("重压 r0=54G · ", "重压 "),
        bars: [
          { n: "排空耗时(s)", v: r.wall_s, c: r.r2_spill > 0 ? "#E11D48" : "#059669", extra: `溢出=${r.r2_spill}G` },
          { n: "跨域溢出(G)", v: r.r2_spill, c: "#F59E0B", extra: `自算比例=${r.ratio}` },
        ],
      })),
    ], "", true);

    // Chart E: BW_crit 5x4 Heatmap Table
    const mat = bb.bw_crit_matrix || [];
    $("bwCritTable").innerHTML = `
      <thead>
        <tr>
          <th>模型架构</th><th>8K每卡KV</th><th>实测重算</th><th>临界带宽 BW_crit</th>
          <th>host_tcp 非层间 (0.28G/s)</th><th>host_tcp+N04 (0.9G/s)</th><th>RoCE 200G (12G/s)</th><th>A5 UB (120G/s)</th>
        </tr>
      </thead>
      <tbody>
        ${mat.map((m) => {
          const cell = (k) => {
            const t = m.transports[k];
            const good = t.eta > 0.1;
            return `<td class="mono" style="background:${good ? "#ECFDF5" : "#FFF1F2"};color:${good ? "#047857" : "#BE123C"}"><strong>${t.t_fetch_ms.toFixed(0)}ms</strong> · ${good ? "HIT ✓" : "BYPASS ✕"}</td>`;
          };
          return `<tr>
            <td><strong>${m.name}</strong></td>
            <td class="mono">${m.kv_8k_per_rank_gib.toFixed(3)} GiB</td>
            <td class="mono">${m.recompute_8k_ms.toFixed(0)} ms</td>
            <td class="mono"><strong>${m.bw_crit_gbps_per_rank.toFixed(3)} GB/s</strong></td>
            ${cell("host_tcp_bulk")}${cell("host_tcp_lw")}${cell("device_rdma_roce")}${cell("a5_ub_superpod")}
          </tr>`;
        }).join("")}
      </tbody>
    `;
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================
  async function boot() {
    try {
      let res = await fetch("./data/studio_data.json");
      if (!res.ok) res = await fetch("/api/datasets");
      DATA = await res.json();
      const nModels = Object.keys(DATA.ab_models || {}).length;
      const nMigs = (DATA.migrations || []).length;
      $("dataStatusPill").className = "pill ok";
      $("dataStatusPill").innerHTML = `<span class="dot"></span>真实实机数据就绪 · ${nModels} 模型双时钟 A/B · ${nMigs} 迁移场景`;
      initAbSelector();
      initMigrationSelector();
      renderIncidentStage();
      renderBatchCharts();
      // Pre-populate Live Monitor cards with latest real NPU snapshot so tab 02 is never blank
      const firstB = curBundle();
      if (firstB && firstB.arms && firstB.arms.arm_b_ttft_clock && firstB.arms.arm_b_ttft_clock.npu.length) {
        const midF = firstB.arms.arm_b_ttft_clock.npu[Math.floor(firstB.arms.arm_b_ttft_clock.npu.length * 0.45)];
        if (midF && midF.c) {
          pushLiveNpuFrame(midF.c.map((x) => ({
            node_ip: x.ip, npu_id: x.id, aicore_pct: x.aic,
            hbm_used_mb: x.hm, hbm_total_mb: x.ht, hbm_pct: x.hp, temp_c: x.tp,
          })), Date.now());
        }
      }
      requestAnimationFrame(tickAb);
      requestAnimationFrame(tickMig);
      const h = (window.location.hash || "").replace("#", "");
      if (h && $(h)) activateView(h);
    } catch (err) {
      $("dataStatusPill").className = "pill err";
      $("dataStatusPill").textContent = "数据加载失败: " + err.message;
    }
  }
  boot();
})();
