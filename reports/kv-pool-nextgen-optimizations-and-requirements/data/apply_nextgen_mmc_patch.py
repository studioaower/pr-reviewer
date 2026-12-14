#!/usr/bin/env python3
"""
Apply 4 surgical Next-Gen C++ optimizations on top of Scheme 2 MemCache 1.5.0:
  1. D-N02: TP-Group-Atomic Cold-Pruning + Whole-Block Key Normalization (@head_or_tp_rank:<N> + trailing @<tp>)
  2. C-N01: MoveBlob Dark-Cache Event-Order Fix (emit KvEventStored(dst) STRICTLY BEFORE KvEventRemoved(src))
  3. D-N03: Storage-Autonomous Capacity-Aware cold_evict_ratio="auto" with 10% headroom guard + JSON telemetry
  4. D-N01/D-N04: High-Concurrency Drain & Layerwise Thread-Pool Unlock
     (DRAIN_POOL_BASE 16->64, CLIENT_THREAD_COUNT 2->8, BatchDataOperation layerwise threshold 24 MiB->1 MiB)
"""
from __future__ import annotations

import pathlib
import sys

SRC = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/lab/mmc_src")


def patch_file(rel: str, old: str, new: str, tag: str) -> None:
    p = SRC / rel
    txt = p.read_text(encoding="utf-8")
    if new in txt:
        print(f"[SKIP already applied] {tag} ({rel})")
        return
    if old not in txt:
        raise RuntimeError(f"[ERROR] Target not found for {tag} in {rel}")
    p.write_text(txt.replace(old, new, 1), encoding="utf-8")
    print(f"[PATCHED] {tag} ({rel})")


def main() -> None:
    # ------------------------------------------------------------------
    # 1. mmc_drain_affinity.h: MmcDrainOptions auto fields + ExtractLogicalBlockKey
    # ------------------------------------------------------------------
    patch_file(
        "src/memcache/csrc/meta_service/mmc_drain_affinity.h",
        """struct MmcDrainOptions {
    /* Pre-drain cold LRU tail eviction ratio on source ranks in [0.0, 0.95]. 0.0 disables cold pruning. */
    double coldEvictRatio{0.0};
    /* Colocate TP shards & coarse prefix chunks within the local topology tier before cross-domain spillover. */
    bool preservePrefixAffinity{true};
};""",
        """struct MmcDrainOptions {
    /* Pre-drain cold LRU tail eviction ratio on source ranks in [0.0, 0.95]. 0.0 disables cold pruning. */
    double coldEvictRatio{0.0};
    /* Storage-autonomous capacity-aware cold pruning (cold_evict_ratio="auto"). */
    bool autoColdEvictRatio{false};
    /* Target free headroom fraction reserved on surviving intra-domain ranks when autoColdEvictRatio is true. */
    double autoHeadroomRatio{0.10};
    /* Colocate TP shards & coarse prefix chunks within the local topology tier before cross-domain spillover. */
    bool preservePrefixAffinity{true};
};""",
        "D-N03 MmcDrainOptions autoColdEvictRatio",
    )

    patch_file(
        "src/memcache/csrc/meta_service/mmc_drain_affinity.h",
        """inline std::string ExtractDrainAffinityGroup(const std::string &objectKey)
{
    if (objectKey.empty()) {
        return {};
    }
    std::string stripped = objectKey;
    const auto lastAt = stripped.rfind('@');
    if (lastAt != std::string::npos && lastAt + 1 < stripped.size()) {
        const std::string tail = stripped.substr(lastAt + 1);
        if (tail.size() <= 4U && IsAsciiDigits(tail)) {
            stripped.erase(lastAt);
        }
    }
    const auto hashAt = stripped.rfind('@');""",
        """inline std::string ExtractLogicalBlockKey(const std::string &objectKey)
{
    if (objectKey.empty()) {
        return {};
    }
    std::string stripped = objectKey;
    static constexpr char kTpTag[] = "@head_or_tp_rank:";
    const auto tpPos = stripped.find(kTpTag);
    if (tpPos != std::string::npos) {
        const auto nextAt = stripped.find('@', tpPos + sizeof(kTpTag) - 1U);
        if (nextAt != std::string::npos) {
            stripped.erase(tpPos, nextAt - tpPos);
        } else {
            stripped.erase(tpPos);
        }
        return stripped;
    }
    const auto lastAt = stripped.rfind('@');
    if (lastAt != std::string::npos && lastAt + 1 < stripped.size()) {
        const std::string tail = stripped.substr(lastAt + 1);
        if (tail.size() <= 4U && IsAsciiDigits(tail)) {
            stripped.erase(lastAt);
        }
    }
    return stripped;
}

inline std::string ExtractDrainAffinityGroup(const std::string &objectKey)
{
    std::string stripped = ExtractLogicalBlockKey(objectKey);
    if (stripped.empty()) {
        return {};
    }
    const auto hashAt = stripped.rfind('@');""",
        "D-N02 ExtractLogicalBlockKey + whole-block TP normalization",
    )

    # ------------------------------------------------------------------
    # 2. mmc_global_allocator.h: add GetRanksUsageSummary for auto cold ratio
    # ------------------------------------------------------------------
    patch_file(
        "src/memcache/csrc/meta_service/mmc_global_allocator.h",
        """    Result Start(const MmcLocation &loc)""",
        """    void GetRanksUsageSummary(const std::vector<uint32_t> &ranks, MediaType media,
                              uint64_t &totalCap, uint64_t &totalUsed)
    {
        totalCap = 0;
        totalUsed = 0;
        globalAllocLock_.LockRead();
        for (uint32_t rank : ranks) {
            const auto iter = allocators_.find(MmcLocation(rank, media));
            if (iter != allocators_.end() && iter->second != nullptr) {
                const auto usage = iter->second->GetUsageInfo();
                totalCap += usage.first;
                totalUsed += usage.second;
            }
        }
        globalAllocLock_.UnlockRead();
    }

    Result Start(const MmcLocation &loc)""",
        "D-N03 MmcGlobalAllocator::GetRanksUsageSummary",
    )

    # ------------------------------------------------------------------
    # 3. mmc_meta_manager.h: DRAIN_POOL_BASE 16->64, resolvedColdEvictRatioBps, Prune signature
    # ------------------------------------------------------------------
    patch_file(
        "src/memcache/csrc/meta_service/mmc_meta_manager.h",
        "constexpr size_t DRAIN_POOL_BASE = 16;",
        "constexpr size_t DRAIN_POOL_BASE = 64;",
        "D-N01 DRAIN_POOL_BASE 16->64",
    )

    patch_file(
        "src/memcache/csrc/meta_service/mmc_meta_manager.h",
        "    std::atomic<uint64_t> coldDroppedKeys{0};",
        "    std::atomic<uint64_t> coldDroppedKeys{0};\n    std::atomic<uint32_t> resolvedColdRatioBpsDram{0};",
        "D-N03 MmcDrainStats resolvedColdRatioBpsDram",
    )

    patch_file(
        "src/memcache/csrc/meta_service/mmc_meta_manager.h",
        """    void PruneColdSourceKeysBeforeDrain(const std::unordered_set<uint32_t> &srcRanks,
                                        const std::array<size_t, MEDIA_NONE> &srcKeyCounts, double coldEvictRatio,
                                        MmcDrainStats &stats);""",
        """    void PruneColdSourceKeysBeforeDrain(const std::unordered_set<uint32_t> &srcRanks,
                                        const std::array<std::unordered_set<std::string>, MEDIA_NONE> &srcKeysByMedia,
                                        const std::array<double, MEDIA_NONE> &coldEvictRatios,
                                        MmcDrainStats &stats);""",
        "D-N02/D-N03 PruneColdSourceKeysBeforeDrain header signature",
    )

    # ------------------------------------------------------------------
    # 4. mmc_meta_manager.cpp:
    #    (a) C-N01 Dark-Cache fix: emit KvEventStored(dst) BEFORE KvEventRemoved(src)
    #    (b) D-N02 TP-Group-Atomic Cold-Pruning
    #    (c) D-N03 Adaptive cold_evict_ratio="auto" resolution
    # ------------------------------------------------------------------
    patch_file(
        "src/memcache/csrc/meta_service/mmc_meta_manager.cpp",
        """        for (const auto &blob : blobs) {
            if (blob != nullptr) {
                KvEventRemoved(key, blob->Rank(), blob->Type());
            }
        }
        KvEventStored(key, dst.rank_, dst.mediaType_);""",
        """        // C-N01 Dark-Cache Fix: emit STORED(dst) BEFORE REMOVED(src) so KV Conductor always finds live
        // (parent_hash, tokens_hash) in cpu_tiers even for hot prefixes older than CONTENT_TTL=300s!
        KvEventStored(key, dst.rank_, dst.mediaType_);
        for (const auto &blob : blobs) {
            if (blob != nullptr) {
                KvEventRemoved(key, blob->Rank(), blob->Type());
            }
        }""",
        "C-N01 MoveBlob Dark-Cache event-order fix",
    )

    patch_file(
        "src/memcache/csrc/meta_service/mmc_meta_manager.cpp",
        """void MmcMetaManager::PruneColdSourceKeysBeforeDrain(const std::unordered_set<uint32_t> &srcRanks,
                                                    const std::array<size_t, MEDIA_NONE> &srcKeyCounts,
                                                    double coldEvictRatio, MmcDrainStats &stats)
{
    const double ratio = ClampColdEvictRatio(coldEvictRatio);
    if (ratio <= 0.0 || srcRanks.empty()) {
        return;
    }""",
        """void MmcMetaManager::PruneColdSourceKeysBeforeDrain(
    const std::unordered_set<uint32_t> &srcRanks,
    const std::array<std::unordered_set<std::string>, MEDIA_NONE> &srcKeysByMedia,
    const std::array<double, MEDIA_NONE> &coldEvictRatios, MmcDrainStats &stats)
{
    const double rHbm = ClampColdEvictRatio(coldEvictRatios[MEDIA_HBM]);
    const double rDram = ClampColdEvictRatio(coldEvictRatios[MEDIA_DRAM]);
    if ((rHbm <= 0.0 && rDram <= 0.0) || srcRanks.empty()) {
        return;
    }""",
        "D-N02/D-N03 PruneColdSourceKeysBeforeDrain entry",
    )

    patch_file(
        "src/memcache/csrc/meta_service/mmc_meta_manager.cpp",
        """        const size_t maxDropForMedia = ComputeColdPruneWindow(srcKeyCounts[media], ratio);
        if (maxDropForMedia == 0U) {
            continue;
        }
        const size_t clusterKeys = metaContainer_->GetKeyCount(media);
        if (clusterKeys == 0U) {
            continue;
        }
        const auto coldCandidates = metaContainer_->GetEvictCandidateKeys(media, clusterKeys);
        size_t droppedForMedia = 0U;
        for (const auto &key : coldCandidates) {
            if (droppedForMedia >= maxDropForMedia || stats.cancelRequested.load(std::memory_order_relaxed)) {
                break;
            }
            bool anyReleased = false;
            while (ReleaseKeyForDrain(key, media, srcRanks) > 0U) {
                anyReleased = true;
            }
            if (anyReleased) {
                ++droppedForMedia;
                ++totalDropped;
            }
        }
    }
    if (totalDropped > 0U) {
        stats.coldDroppedKeys.fetch_add(totalDropped, std::memory_order_relaxed);
        MMC_LOG_INFO("drain: pre-dropped " << totalDropped << " cold LRU keys on source ranks (ratio=" << ratio << ")");
    }""",
        """        const double ratio = ClampColdEvictRatio(coldEvictRatios[media]);
        const auto &srcKeys = srcKeysByMedia[media];
        const size_t maxDropForMedia = ComputeColdPruneWindow(srcKeys.size(), ratio);
        if (maxDropForMedia == 0U) {
            continue;
        }
        const size_t clusterKeys = metaContainer_->GetKeyCount(media);
        if (clusterKeys == 0U) {
            continue;
        }
        // D-N02: TP-Group-Atomic Cold-Pruning — group source keys by logical block key so NO TP shard is sheared!
        std::unordered_map<std::string, std::vector<std::string>> groupToKeys;
        groupToKeys.reserve(srcKeys.size());
        for (const auto &k : srcKeys) {
            groupToKeys[ExtractLogicalBlockKey(k)].push_back(k);
        }
        const auto coldCandidates = metaContainer_->GetEvictCandidateKeys(media, clusterKeys);
        std::unordered_set<std::string> visitedGroups;
        visitedGroups.reserve(groupToKeys.size());
        size_t droppedForMedia = 0U;
        for (const auto &key : coldCandidates) {
            if (droppedForMedia >= maxDropForMedia || stats.cancelRequested.load(std::memory_order_relaxed)) {
                break;
            }
            if (srcKeys.find(key) == srcKeys.end()) {
                continue;
            }
            const std::string logicalKey = ExtractLogicalBlockKey(key);
            if (!visitedGroups.insert(logicalKey).second) {
                continue;
            }
            const auto git = groupToKeys.find(logicalKey);
            if (git == groupToKeys.end()) {
                continue;
            }
            const auto &siblings = git->second;
            if (droppedForMedia + siblings.size() > maxDropForMedia) {
                if (droppedForMedia > 0U) {
                    break;
                }
                continue;
            }
            for (const auto &sib : siblings) {
                bool anyReleased = false;
                while (ReleaseKeyForDrain(sib, media, srcRanks) > 0U) {
                    anyReleased = true;
                }
                if (anyReleased) {
                    ++droppedForMedia;
                    ++totalDropped;
                }
            }
        }
    }
    if (totalDropped > 0U) {
        stats.coldDroppedKeys.fetch_add(totalDropped, std::memory_order_relaxed);
        MMC_LOG_INFO("drain: TP-atomic pre-dropped " << totalDropped << " cold LRU keys (hbmRatio=" << rHbm
                                                     << ", dramRatio=" << rDram << ")");
    }""",
        "D-N02 TP-Group-Atomic Cold-Pruning loop",
    )

    patch_file(
        "src/memcache/csrc/meta_service/mmc_meta_manager.cpp",
        """    if (ClampColdEvictRatio(stats->options.coldEvictRatio) > 0.0) {
        PruneColdSourceKeysBeforeDrain(effectiveSrcSet, srcKeyCounts, stats->options.coldEvictRatio, *stats);""",
        """    std::array<double, MEDIA_NONE> resolvedRatios{
        ClampColdEvictRatio(stats->options.coldEvictRatio),
        ClampColdEvictRatio(stats->options.coldEvictRatio),
    };
    if (stats->options.autoColdEvictRatio) {
        std::vector<uint32_t> srcVec(effectiveSrcSet.begin(), effectiveSrcSet.end());
        const double headroom = std::min(0.50, std::max(0.0, stats->options.autoHeadroomRatio));
        for (const auto media : {MEDIA_HBM, MEDIA_DRAM}) {
            if (srcKeyCounts[media] == 0U) {
                resolvedRatios[media] = 0.0;
                continue;
            }
            uint64_t srcCap = 0, srcUsed = 0;
            globalAllocator_->GetRanksUsageSummary(srcVec, media, srcCap, srcUsed);
            const auto &allDst = dstByMedia.at(media);
            const size_t intraN = intraCounts[media] > 0U ? std::min(intraCounts[media], allDst.size()) : allDst.size();
            std::vector<uint32_t> localDst(allDst.begin(), allDst.begin() + intraN);
            uint64_t dstCap = 0, dstUsed = 0;
            globalAllocator_->GetRanksUsageSummary(localDst, media, dstCap, dstUsed);
            const uint64_t dstFree = dstCap > dstUsed ? (dstCap - dstUsed) : 0ULL;
            const uint64_t usableFree = static_cast<uint64_t>(static_cast<double>(dstFree) * (1.0 - headroom));
            if (srcUsed == 0ULL || usableFree >= srcUsed) {
                resolvedRatios[media] = 0.0;
            } else {
                const double raw = 1.0 - static_cast<double>(usableFree) / static_cast<double>(srcUsed);
                resolvedRatios[media] = ClampColdEvictRatio(raw);
            }
        }
        MMC_LOG_INFO("drain: autoColdEvictRatio resolved hbm=" << resolvedRatios[MEDIA_HBM]
                                                               << ", dram=" << resolvedRatios[MEDIA_DRAM]);
    }
    stats->resolvedColdRatioBpsDram.store(static_cast<uint32_t>(std::round(resolvedRatios[MEDIA_DRAM] * 10000.0)),
                                          std::memory_order_relaxed);
    if (resolvedRatios[MEDIA_HBM] > 0.0 || resolvedRatios[MEDIA_DRAM] > 0.0) {
        PruneColdSourceKeysBeforeDrain(effectiveSrcSet, srcKeysByMedia, resolvedRatios, *stats);""",
        "D-N03 Adaptive autoColdEvictRatio resolution in Drain()",
    )

    # ------------------------------------------------------------------
    # 5. mmc_http_server.cpp + mmc_rest_api_facade.cpp: accept "auto" + report resolved ratio
    # ------------------------------------------------------------------
    patch_file(
        "src/memcache/csrc/meta_service/mmc_http_server.cpp",
        """            if (body.contains("cold_evict_ratio") && !body["cold_evict_ratio"].is_null()) {
                if (!body["cold_evict_ratio"].is_number()) {
                    return ReplyJsonError400(ctx, "'cold_evict_ratio' must be a number in [0.0, 0.95]");
                }
                const double ratio = body["cold_evict_ratio"].get<double>();
                if (std::isnan(ratio) || ratio < 0.0 || ratio > 0.95) {
                    return ReplyJsonError400(ctx, "'cold_evict_ratio' must be in [0.0, 0.95]");
                }
                drainOptions.coldEvictRatio = ratio;
            }""",
        """            if (body.contains("cold_evict_ratio") && !body["cold_evict_ratio"].is_null()) {
                if (body["cold_evict_ratio"].is_string() && body["cold_evict_ratio"].get<std::string>() == "auto") {
                    drainOptions.autoColdEvictRatio = true;
                    drainOptions.coldEvictRatio = 0.0;
                } else if (body["cold_evict_ratio"].is_number()) {
                    const double ratio = body["cold_evict_ratio"].get<double>();
                    if (std::isnan(ratio) || ratio < 0.0 || ratio > 0.95) {
                        return ReplyJsonError400(ctx, "'cold_evict_ratio' must be in [0.0, 0.95]");
                    }
                    drainOptions.coldEvictRatio = ratio;
                } else {
                    return ReplyJsonError400(ctx, "'cold_evict_ratio' must be 'auto' or a number in [0.0, 0.95]");
                }
            }
            if (body.contains("auto_headroom_ratio") && body["auto_headroom_ratio"].is_number()) {
                drainOptions.autoHeadroomRatio = std::min(0.50, std::max(0.0, body["auto_headroom_ratio"].get<double>()));
            }""",
        "D-N03 HTTP endpoint accepts cold_evict_ratio='auto'",
    )

    patch_file(
        "src/memcache/csrc/meta_service/mmc_rest_api_facade.cpp",
        """    item["cold_evict_ratio"] = ClampColdEvictRatio(stats.options.coldEvictRatio);""",
        """    item["cold_evict_mode"] = stats.options.autoColdEvictRatio ? "auto" : "fixed";
    item["cold_evict_ratio"] = ClampColdEvictRatio(stats.options.coldEvictRatio);
    item["resolved_cold_evict_ratio"] = static_cast<double>(stats.resolvedColdRatioBpsDram.load()) / 10000.0;""",
        "D-N03 DrainStatsToJson resolved_cold_evict_ratio",
    )

    # ------------------------------------------------------------------
    # 6. LocalService & Client thread count 2->8 + Layerwise fanout threshold 24 MiB -> 1 MiB
    # ------------------------------------------------------------------
    patch_file(
        "src/memcache/csrc/local_service/mmc_local_service_default.cpp",
        "constexpr int CLIENT_THREAD_COUNT = 2;",
        "constexpr int CLIENT_THREAD_COUNT = 8;",
        "D-N01 LocalService CLIENT_THREAD_COUNT 2->8",
    )
    patch_file(
        "src/memcache/csrc/client/mmc_client_default.cpp",
        "constexpr int CLIENT_THREAD_COUNT = 2;",
        "constexpr int CLIENT_THREAD_COUNT = 8;",
        "D-N01 Client CLIENT_THREAD_COUNT 2->8",
    )
    patch_file(
        "src/memcache/csrc/client/mmc_client_default.cpp",
        "    size_t minBytesForConcurrency = batchChunkSize_ * batchChunkCount_;",
        "    // D-N04: Unlock multi-thread fanout for 48L/64L layerwise slices (down to 1 MiB instead of 24 MiB)\n    size_t minBytesForConcurrency = std::min<size_t>(batchChunkSize_ * batchChunkCount_, 1024ULL * 1024ULL);",
        "D-N04 BatchDataOperation 1 MiB concurrency threshold",
    )
    print("ALL_NEXTGEN_PATCHES_APPLIED_CLEANLY")


if __name__ == "__main__":
    main()
