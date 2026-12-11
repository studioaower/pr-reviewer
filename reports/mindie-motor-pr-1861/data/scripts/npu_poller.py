#!/usr/bin/env python3
"""Host-side 5-second Ascend NPU telemetry poller using `npu-smi info`."""
import json
import os
import re
import socket
import subprocess
import sys
import time
from datetime import datetime, timezone, timedelta

CST = timezone(timedelta(hours=8))

RE_LINE1 = re.compile(r"^\|\s*(\d+)\s+(\S+)\s*\|\s*(\S+)\s*\|\s*([\d.]+)\s+(\d+)\s+")
RE_LINE2 = re.compile(r"^\|\s*(\d+)\s*\|\s*([0-9A-Fa-f:.]+)\s*\|\s*(\d+)\s+\d+\s*/\s*\d+\s+(\d+)\s*/\s*(\d+)")


def parse_npu_smi(text: str):
    cards = []
    lines = text.splitlines()
    i = 0
    while i < len(lines) - 1:
        m1 = RE_LINE1.match(lines[i])
        if m1:
            m2 = RE_LINE2.match(lines[i + 1])
            if m2:
                hbm_used = int(m2.group(4))
                hbm_total = int(m2.group(5))
                cards.append({
                    "npu": int(m1.group(1)),
                    "model": m1.group(2),
                    "health": m1.group(3),
                    "power_w": float(m1.group(4)),
                    "temp_c": int(m1.group(5)),
                    "aicore_pct": int(m2.group(3)),
                    "hbm_used_mb": hbm_used,
                    "hbm_total_mb": hbm_total,
                    "hbm_pct": round(100.0 * hbm_used / hbm_total, 2) if hbm_total else 0.0,
                })
                i += 2
                continue
        i += 1
    return cards


def main():
    host_ip = sys.argv[1]
    out_path = sys.argv[2]
    interval = float(sys.argv[3]) if len(sys.argv) > 3 else 5.0
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    phase_file = "/tmp/pr1861-lab/results/current_phase.txt"

    while True:
        t0 = time.time()
        try:
            res = subprocess.run(["npu-smi", "info"], capture_output=True, text=True, timeout=8)
            cards = parse_npu_smi(res.stdout)
            err = None
        except Exception as e:
            cards = []
            err = str(e)

        phase = ""
        if os.path.exists(phase_file):
            try:
                phase = open(phase_file).read().strip()
            except Exception:
                pass

        now = datetime.now(CST)
        aic = [c["aicore_pct"] for c in cards]
        hbms = [c["hbm_pct"] for c in cards]
        pwrs = [c["power_w"] for c in cards]
        rec = {
            "ts": round(t0, 2),
            "ts_cst": now.strftime("%Y-%m-%d %H:%M:%S"),
            "host_ip": host_ip,
            "hostname": socket.gethostname(),
            "phase": phase,
            "n_cards": len(cards),
            "aicore_mean_pct": round(sum(aic) / len(aic), 2) if aic else 0.0,
            "aicore_max_pct": max(aic) if aic else 0,
            "hbm_mean_pct": round(sum(hbms) / len(hbms), 2) if hbms else 0.0,
            "hbm_used_gb_total": round(sum(c["hbm_used_mb"] for c in cards) / 1024.0, 2),
            "power_w_total": round(sum(pwrs), 1),
            "cards": cards,
        }
        if err:
            rec["error"] = err
        with open(out_path, "a") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            f.flush()
        dt = time.time() - t0
        if dt < interval:
            time.sleep(interval - dt)


if __name__ == "__main__":
    main()
