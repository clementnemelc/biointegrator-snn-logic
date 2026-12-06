---
type: 結果報告
purpose: 4-bit 平坦 RCG 再用 LP merge 壓小（4-bit 最佳結果）
summary: |
  LP merge 把 4-bit 平坦 RCG 從 80 gates 壓到 40 gates、257 synapses，仍 depth 3、1,024/1,024 全對。代價是權重變大（max |w|=40，7-bit）。
status: active
date: 2026-11-05
produced_by: ["[[rcg_alu4_lp_merge.py]]"]
cites: ["[[RCG_ALU_PHASE1]]", "[[RCG_ALU_PHASE1_DECOMPOSED]]"]
---
# Phase 1：4-bit ALU 平坦 RCG + LP merge

**日期**：2026-11-05  
**任務**：4-bit ALU（ADD/AND/OR/XOR，2-bit select），10 inputs、4 outputs、1,024 rows  
**方法**：平坦 RCG（76 cubes）→ 第 4.3 節 pairwise LP merge  
**驗證**：完整 1,024 rows、\(T=3\)

---

## 0. 結果

| 指標 | 平坦 cube | **平坦 + LP merge** | 分解式 |
|---|---:|---:|---:|
| 正確率 | 1,024/1,024 | **1,024/1,024** | 1,024/1,024 |
| hidden gates | 76 cubes | **36 gates** | 96 subnet gates |
| OR gates | 4 | 4 | 4 mux OR（+16 mux AND +16 subnet OR） |
| 總 gates | 80 | **40** | 116 |
| neurons | 90 | **50** | 126 |
| synapses | 475 | **257** | 452 |
| 深度 | 3 | **3** | 5 |
| \(T_{\min}\) | 3 | **3** | 5 |
| 權重 | ±1（1-bit） | max \|w\|=40（7-bit） | ±1（1-bit） |
| max fan-in | 8 | 10 | 6 |
| 執行時間 | 0.48 s | 92.49 s | 0.77 s |
| RTL ratio（threshold / 68） | 1.18× | **0.59×** | 1.71× |
| RTL ratio（2-input equiv / 68） | 5.81× | **3.19×** | 4.94× |

**LP merge 把 76 cubes 壓到 36 個 threshold gates：gates 80→40、neurons 90→50、synapses 475→257，仍然是 \(T=3\)、1,024/1,024。**

---

## 1. 每個 output bit 的合併

| bit | cubes | merged gates | merges |
|---|---:|---:|---:|
| P0 | 6 | 3 | 3 |
| P1 | 10 | 6 | 4 |
| P2 | 20 | 9 | 11 |
| P3 | 40 | 18 | 22 |
| **合計** | **76** | **36** | **40** |

- 40 次 merge，移除 40 個 gates。
- P3（MSB）從 40 cubes 壓到 18 gates，是最大貢獻。
- 合併後的 gate 不再是 cube；它是一般整數 threshold gate。

---

## 2. 合併後的 fan-in 與精度

| literals k | gates |
|---:|---:|
| 3 | 2 |
| 4 | 6 |
| 5 | 6 |
| 6 | 8 |
| 7 | 4 |
| 8 | 6 |
| 9 | 3 |
| 10 | 1 |

- Max fan-in 10；比 cube-only 的 8 寬。
- max \(|w|=40\)、max \(\theta=40\)。
- weight bits = **7 signed**（40 < 64）。
- threshold bits = 6（40 < 64）。

LP merge 用「較寬的整數權重 + 較大的 fan-in」換取更少的 gates/synapses；這和 cube-only 的 ±1 是不同硬體取捨。

---

## 3. Synapse 分解

| 元件 | synapses |
|---|---:|
| merged gate fan-in | 221 |
| OR fan-in | 36 |
| **合計** | **257** |

- 2-input equivalent：\((221-36) + (36-4) = 185 + 32 = **217**\)。
- 比 cube-only 的 475 少 **218 條（−45.9%）**。
- 比分解式的 452 少 **195 條（−43.1%）**。

---

## 4. 與 RTL 的比值

RTL 估計：68 個 2-input gates（ADD 20 + AND/OR/XOR 12 + 4:1 mux 36）。

| 指標 | 平坦 cube | 平坦 + LP | 分解式 |
|---|---:|---:|---:|
| threshold gates | 80 | **40** | 116 |
| threshold / RTL | 1.18× | **0.59×** | 1.71× |
| 2-input equivalent | 395 | **217** | 336 |
| 2-input / RTL | 5.81× | **3.19×** | 4.94× |

- 若把 multi-input threshold gate 當一個 gate，LP merge 後只有 **40 個 gates**，比 RTL 的 68 還少。
- 若展開成 2-input gates，仍需 217 個，是 RTL 的 3.19 倍；但已比 cube-only（5.81×）與分解式（4.94×）好。
- 這是指標，不是實際 synthesis；LP-merged gate 的 7-bit 權重與 10-input fan-in 需要硬體支援。

---

## 5. 為什麼 LP merge 有效

1. **ALU 的 1-set 有大量重疊 cubes**：多個 cubes 可以被一個 threshold gate 的 union 覆蓋。
2. **P3 的 40 個 cubes 壓到 18 個 gates**：MSB 的 carry/select 結構特別適合 threshold 合併。
3. **合併只接受 synapse 不增加**：所以 257 < 475，不是用更多連線換 gates。
4. **代價是精度**：max \(|w|=40\)，需要 7-bit 權重；cube-only 只需 ±1。

---

## 6. Phase 1 最終結果（4-bit ALU）

| 版本 | gates | neurons | synapses | depth | T | 權重 | 1,024 rows |
|---|---:|---:|---:|---:|---:|---|---|
| Hand RTL estimate | 68（2-input） | — | — | — | — | — | — |
| Flat cube | 80 | 90 | 475 | 3 | 3 | ±1 | 100% |
| Flat + LP merge | **40** | **50** | **257** | **3** | **3** | max40 / 7-bit | **100%** |
| Decomposed | 116 | 126 | 452 | 5 | 5 | ±1 | 100% |

**4-bit 的最佳結果是 flat + LP merge：40 gates / 50 neurons / 257 synapses / T=3 / 100%。**

---

## 7. 限制

- LP merge 是 pairwise；沒有窮舉 3–4 個 gates 的合併，所以 36 gates 不是已證明的全域最小。
- 沒有跨 output bit 共享 merged gates；每個 bit 的 gates 仍獨立。
- 權重 7-bit、fan-in 10，比 cube-only 的 1-bit、fan-in 8 複雜。
- 92.49 秒是離線最佳化時間；cube-only 只要 0.48 秒。
- \(T=3\) 是演算法 ticks，不是硬體延遲。

---

## 8. 重現

```bash
python biointergator-v2/experiments/rcg/rcg_alu4.py
python biointergator-v2/experiments/rcg/rcg_alu4_lp_merge.py
```

輸出：

- `_v2_smoke/rcg_alu4/result.json`
- `_v2_smoke/rcg_alu4_lp_merge/result.json`
- `rcg_alu4.py`、`rcg_alu4_lp_merge.py`
