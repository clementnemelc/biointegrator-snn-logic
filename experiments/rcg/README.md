---
type: 索引
purpose: RCG 研究索引：各版本結果與閱讀順序
summary: |
  4-bit 最佳是 40 gates／257 synapses／depth 3；8-bit 只能走 bit-sliced：depth-13 版 350/968，depth-8 版 434/1,412，都通過 524,288 列驗證。
status: active
date: 2026-11-06
---
# RCG 研究索引：從 4-bit 校準到 8-bit netlist

**整理日期**：2026-11-06  
**範圍**：`RCG_ALU_PHASE1_DECOMPOSED` 之後的所有 ALU 結果  
**目的**：把「哪個版本、多少 gates/synapses/depth、是否驗證、還缺什麼」放在同一頁。

---

## 0. 一句話

> 4-bit ALU 的最佳結果是 **flat + LP merge：40 gates / 257 synapses / depth 3 / T=3**；  
> 8-bit 的精確 flat 與 16-input per-op RCG 都因 cube 爆炸不可行；  
> 可行的 8-bit 版本是 **bit-sliced netlist**：depth-13 版 350 gates / 968 synapses / T≈14；depth-8 版 434 gates / 1,412 synapses / T≈9。兩者都已用 524,288 列全數驗證，depth ≤8 已達成。

---

## 1. 時間線

| 階段 | 問題 | 結果 | 報告 |
|---|---|---|---|
| Phase 1 flat | 4-bit ALU 能不能用 flat RCG 做出來？ | 可以：80 gates / 475 syn / T=3 | `RCG_ALU_PHASE1.md` |
| Phase 1 decomposed | 分解式 vs 平坦式，哪個好？ | 平坦 gates/neurons/depth 勝；分解只省 23 syn | `RCG_ALU_PHASE1_DECOMPOSED.md` |
| Phase 1 LP merge | 4-bit flat 能不能更小？ | 40 gates / 257 syn / T=3 | `RCG_ALU_PHASE1_LP_MERGE.md` |
| Phase 2 scale pilot | 8-bit flat / 16-input per-op 可行嗎？ | 不可行：ADD 65,280 cubes；flat 單 bit 148k–171k | `RCG_ALU8_SCALE_PILOT.md` |
| Bit-sliced pilot | 改用小 subnet 可行嗎？ | ADD/SUB 已驗證；估算 ~378 gates | `RCG_ALU8_BITSLICED_PILOT.md` |
| Step 1–2 | FA threshold carry + 4-bit sliced | FA 6 gates/19 syn；4-bit sliced 64/180/depth8 | `RCG_ALU_BITSLICED_STEP1_2.md` |
| 8-bit netlist | 完整 8-bit + 524k 驗證 | 350/968/depth13/T14/0 errors | `RCG_ALU8_NETLIST_FINAL.md` |
| Depth-8 | 壓 depth 到 ≤8 | 434/1,412/depth8/T9/0 errors | `RCG_ALU8_NETLIST_DEPTH8.md` |

背景（4×4 multiplier，不是 ALU）：`RCG_MULT4_REPORT.md`。

---

## 2. 主要結果表

| 版本 | 任務 | rows | gates | gates/bit | synapses | depth | T | 權重 | 驗證 |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| Flat 4-bit | 4 ops, 2-bit select | 1,024 | 80 | 20 | 475 | 3 | 3 | ±1 | 1,024/1,024 |
| Decomposed 4-bit | 4 ops, 2-bit select | 1,024 | 116 | 29 | 452 | 5 | 5 | ±1 | 1,024/1,024 |
| **Flat 4-bit + LP** | 4 ops, 2-bit select | 1,024 | **40** | **10** | **257** | **3** | **3** | max40 / 7-bit | 1,024/1,024 |
| Sliced 4-bit | 4 ops, 2-bit select | — | 64 | 16 | 180 | 8 | 9 | ±1 | block exact |
| **Sliced 8-bit netlist** | 8 ops, 3-bit select | **524,288** | **350** | **43.75** | **968** | **13** | **14** | ±1 | **0 bad bits** |
| **Sliced 8-bit depth-8** | 8 ops, 3-bit select | **524,288** | **434** | **54.25** | **1,412** | **8** | **9** | ±1 | **0 bad bits** |
| Sliced 8-bit depth-8 tree | 8 ops, 3-bit select | 524,288 | 441 | 55.125 | 1,419 | 9 | 10 | ±1 | 0 bad bits |
| RTL 8-bit baseline（估） | 8 ops | — | ~456（2-input） | ~57 | — | — | — | — | rough model |
| Flat 8-bit（精確） | 8 ops | 524,288 | >1M cubes | — | — | 3 | 3 | — | **不可行** |
| 16-input per-op（精確） | 8 ops | 65,536/op | ADD 65,280 cubes | — | — | — | — | — | **不可行** |

### gates/bit 正規化

\[
\text{flat 4-bit LP}=10,\quad
\text{sliced 4-bit}=16,\quad
\text{sliced 8-bit depth-13}=43.75,\quad
\text{sliced 8-bit depth-8}=54.25,\quad
\text{RTL 8-bit}\approx57.
\]

8-bit sliced 的 gates/bit 是 4-bit sliced 的 **2.7×**；主要成本是 shifter（3 stages × 8 bits × 2）與 8:1 mux（8 bits × 8 ops）。

---

## 3. 為什麼 8-bit flat / per-op 不可行

| 方法 | 最大 cube 數 | 為什麼不可行 |
|---|---:|---|
| 8-bit ADD（16-input） | 65,280 | cover 有 32k constraints × 32k vars |
| Flat 8-bit ALU 單 bit | 148,384–170,880 | 8 bits 合計 >1M cubes |
| Flat 8-bit ALU 全部 | >1M | 枚舉 4–5 分鐘，cover/建網更久 |

所以 8-bit 只能走 **bit-sliced**（或限制 fan-in 的近似法）。

---

## 4. 8-bit netlist 的重點

| 指標 | depth-13 版 | **depth-8 版** |
|---|---:|---:|
| gates | 350 | **434** |
| synapses | 968 | **1,412** |
| depth | 13 | **8** |
| T（estimate） | 14 | **9** |
| gates/bit | 43.75 | **54.25** |
| weight bits | 1（±1） | 1（±1） |
| max fan-in | 9 | 15（OR） |
| 邏輯驗證 | 0/524,288 | **0/524,288** |

depth-8 的 per-op mismatch：ADD/SUB/AND/OR/XOR/SLT/SLL/SRL 全部 **0**。

### 後續測試

| 測試 | 結果 |
|---|---|
| SNN engine 抽樣（1,034 patterns） | **T=9：bit 1.0000 / case 1.0000** |
| comparator LP merge | LT4/GT4 各 15→2 gates、79→18 syn；投影全網 395 gates / 1,229 syn |
| max fan-in 15 OR → tree | 441 gates / 1,419 syn / depth 9 / T=10；fan-in 15→9 |

Block depths：

| block | depth-13 | **depth-8** |
|---|---:|---:|
| ADD/SUB | 9 | **6** |
| SLL | 6 | 6 |
| SRL | 3 | 3 |
| SLT | 11 | **6** |
| final 8:1 mux | 13 | **8** |

depth-8 的臨界路徑：

```
ADD/SUB (6) -> final mux (2) = 8
SLT (6)     -> final mux (2) = 8
shifter (6) -> final mux (2) = 8
```

**depth ≤8 已達成**，代價是 gates +24%、synapses +45.9%。  
詳細改動（g/p 直接由 op bits 計算、4-bit comparator RCG 取代 A−B sign）見 `RCG_ALU8_NETLIST_DEPTH8.md`。

---

## 5. 檔案地圖

### 報告（依閱讀順序）

1. `RCG_ALU_PHASE1.md` — flat 4-bit baseline
2. `RCG_ALU_PHASE1_DECOMPOSED.md` — decomposed vs flat
3. `RCG_ALU_PHASE1_LP_MERGE.md` — 4-bit 最佳結果
4. `RCG_ALU8_SCALE_PILOT.md` — 8-bit 精確法為何不可行
5. `RCG_ALU8_BITSLICED_PILOT.md` — bit-sliced ADD/SUB pilot
6. `RCG_ALU_BITSLICED_STEP1_2.md` — FA threshold + 4-bit sliced + Pareto
7. `RCG_ALU8_NETLIST_FINAL.md` — 完整 8-bit + 524k 驗證（depth 13）
8. `RCG_ALU8_NETLIST_DEPTH8.md` — depth 8 最佳化 + 524k 驗證
9. `RCG_MULT4_REPORT.md` — 4×4 multiplier 背景

### 腳本

| 腳本 | 用途 |
|---|---|
| `rcg_alu4.py` | 4-bit flat RCG |
| `rcg_alu4_decomposed.py` | 4-bit decomposed RCG |
| `rcg_alu4_lp_merge.py` | 4-bit flat + LP merge |
| `rcg_alu8_netlist.py` | 完整 8-bit bit-sliced netlist + bitset 驗證（depth 13） |
| `rcg_alu8_netlist_depth8.py` | depth-8 最佳化 netlist（g/p direct + 4-bit comparator） |
| `rcg_alu8_netlist_depth8_tree.py` | depth-8 + tree OR 變體 |
| `rcg_alu8_lp_merge_probe.py` | 4-bit comparator 的 LP merge probe |
| `rcg_mult4.py` | 4×4 multiplier cube+MILP |
| `rcg_lp_merge.py` | 4×4 multiplier LP merge |
| `rcg_prune.py` | 4×4 multiplier pruning/weighted cover |

`rcg_alu8_decomposed.py` 是早期 16-input 原型（4+4 packing），**結果不正確，已移到 `_archive/`，不要使用**。

### 結果 JSON

`results/`：

| 檔案 | 對應 |
|---|---|
| `rcg_alu4.json` | 4-bit flat |
| `rcg_alu4_decomposed.json` | 4-bit decomposed |
| `rcg_alu4_lp_merge.json` | 4-bit flat + LP |
| `rcg_alu8_netlist.json` | 8-bit netlist（depth 13） |
| `rcg_alu8_netlist_depth8.json` | 8-bit netlist（depth 8） |
| `rcg_alu8_netlist_depth8_tree.json` | 8-bit netlist（depth 8 + tree OR） |
| `rcg_alu8_lp_merge_probe.json` | 4-bit comparator LP merge probe（projection only） |

> 這五個 JSON 是從舊 `_v2_smoke` 複製的小結果；腳本目前仍輸出到 `_v2_smoke/`，重跑時請以各報告內的指令為準。

---

## 6. 尚未完成 / 風險

- **depth ≤8 已達成，但面積變大**：gates 350→434（+24%）、synapses 968→1,412（+45.9%）。
- **8-bit 只有邏輯驗證 + 抽樣回放**：524,288 列 bitset 全對；engine 只抽 1,034 patterns（T=9 全對），沒有 524k 全 engine 回放。
- **LP merge 只有 block-level 結果**：comparator 15→2 gates，投影 395/1,229，尚未重新接線與重驗。
- **max fan-in 15 的 OR gate**：tree 版本 fan-in 15→9，但 depth 8→9、gates +7。
- **8-bit 沒有 LP merge 進主 netlist**：若整合，gates 可能降到 ~395，但權重會從 ±1 變大。
- **RTL 8-bit baseline 是 rough model**：~456 個 2-input gates，不是 synthesis 結果。
- **`rcg_alu8_decomposed.py` 是錯誤原型**：已歸檔，避免誤用。

---

## 7. 建議下一步

1. 對 depth-8 netlist 做 **LP merge**，看 gates/synapses 能降多少、權重位寬如何變。
2. 用 SNN engine 對 8-bit netlist 做**抽樣回放**，確認 netlist depth 與實際 \(T\) 的關係。
3. 把 max fan-in 15 的 OR gate 換成 tree，量 depth 與 gates 的取捨。
4. 把「gates/bit」與「depth」畫成 Pareto 圖，加入 RTL 8-bit baseline。
5. 若硬體允許，比較 depth-13（350/968）與 depth-8（434/1,412）哪個更適合目標平台。
