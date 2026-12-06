---
type: 結果報告
purpose: 改用 bit-sliced 小 subnet 是否可行（ADD/SUB 驗證＋成本估算）
summary: |
  ADD/SUB block 用全部 65,536 組 A,B 驗證 0 錯；其餘 ops 只做成本估算，完整 netlist 當時尚未接線。
status: history
date: 2026-11-05
cites: ["[[RCG_ALU8_SCALE_PILOT]]"]
todo: 產生腳本不明（文內只有偽碼），待補 produced_by
---
# 8-bit ALU：bit-sliced 分解 pilot

> **後續**：完整 netlist 已完成（depth-13：350/968；depth-8：434/1,412）。見 `RCG_ALU8_NETLIST_FINAL.md` 與 `RCG_ALU8_NETLIST_DEPTH8.md`。本文保留 block-level pilot 作為歷程。

**日期**：2026-11-05  
**背景**：8-bit 精確 RCG（flat 19-input 或 16-input per-op）cube 數爆炸；改用 bit-sliced 小 subnet。  
**狀態**：ADD/SUB block 已建構並用全 65,536 組 A,B 驗證；其餘 ops 完成 block 成本估算，完整 netlist 尚未接線。

---

## 1. 為什麼要 bit-sliced

| 方法 | cube 數 | 可行性 |
|---|---:|---|
| 8-bit ADD（16-input） | 65,280 | 不可行（cover 太大） |
| Flat 8-bit ALU 單 bit | 148k–171k | 不可行（>1M total） |
| Bit-sliced 1-bit blocks | 每個 2–4 cubes | **可行** |

---

## 2. ADD/SUB block（已驗證）

### 2.1 1-bit full adder 的 RCG

| 輸出 | cubes | fan-in | gates | synapses |
|---|---:|---|---:|---:|
| sum（XOR3） | 4 | 3,3,3,3 | 5（4 cube + 1 OR） | 16 |
| carry（majority） | 3 | 2,2,2 | 4（3 cube + 1 OR） | 9 |
| **FA 合計** | 7 | — | **9** | **25** |

### 2.2 8-bit ripple ADD/SUB

- 8 個 full adders：\(8\times9=72\) gates、\(8\times25=200\) synapses。
- SUB 需要 8 個 2-input XOR 反轉 B：
  - 每個 XOR：2 cubes + OR = 3 gates、6 synapses。
  - \(8\times3=24\) gates、\(8\times6=48\) synapses。
- 合計：**96 gates、248 synapses**。
- 深度：每個 FA 是 2 層（cube → OR），ripple carry 串 8 級 → 約 **17 層**。

### 2.3 驗證

用 Python bit-level model 跑完所有 \(256\times256=65{,}536\) 組 A,B：

| 功能 | 錯誤數 |
|---|---:|
| ADD | **0 / 65,536** |
| SUB | **0 / 65,536** |

這是邏輯層驗證，不是 SNN engine 回放；SNN 的 timing 會更差（ripple carry）。

---

## 3. 其餘 block 的成本估算

| block | 內容 | gates | synapses |
|---|---|---:|---:|
| AND / OR / XOR | 8 bits，每個 2-input gate | 56 | 96 |
| SLL / SRL | 3-stage barrel shifter ×2，2:1 mux | 144 | 288 |
| SLT | 共用 SUB 的 sign + overflow 邏輯 | ~10 | ~20 |
| 8:1 mux | 8 bits ×（8 op-gated AND + OR） | 72 | 320 |
| ADD/SUB | 8-bit ripple + B inversion | 96 | 248 |
| **合計（估）** | — | **~378** | **~972** |

- 最大 fan-in：mux term 4、cube 3。
- 權重：±1（cube gates）。
- 深度：ADD/SUB 17 層 + mux 2 層 ≈ **19–20 層**。
- RTL 比值：\(378/68\approx5.6\times\)（threshold gates vs 68 個 2-input RTL gates）。
- 2-input equivalent 會更高，因為每個 threshold gate 是多輸入。

> 這些是 block-level 估算，不是完整接線後的 exact netlist；mux、shift、SLT 的實際 gate 數會依共用/化簡而變。

---

## 4. 關鍵取捨

| 方法 | gates | synapses | depth | 可行性 |
|---|---:|---:|---:|---|
| Flat 4-bit ALU（已完成） | 80 | 475 | 3 | 可行 |
| Flat 4-bit + LP merge（已完成） | 40 | 257 | 3 | 可行 |
| Flat 8-bit（精確） | 百萬級 | — | 3 | 不可行 |
| Bit-sliced 8-bit（估） | ~378 | ~972 | ~19–20 | 可行，但很深 |

**Bit-sliced 8-bit 是 tractable，但 latency 會從 \(T=3\) 變成約 \(T=19\)–20；這是 area–latency 的巨大交換。**

若要降低深度，需要：

- carry-lookahead / parallel-prefix adder（4-bit 或 8-bit CLA）；
- barrel shifter 的 log-stage 已經是最淺；
- comparator 用 parallel prefix；
- 或接受 ripple carry 的深度。

---

## 5. 下一步

1. 把 ADD/SUB、AND/OR/XOR、SLL/SRL、SLT、8:1 mux 接成完整 8-bit ALU netlist。
2. 用 V2 network JSON 匯出，對 524,288 rows 做邏輯驗證（不是全部 engine 回放）。
3. 抽樣 engine 回放確認 \(T\)。
4. 比較 bit-sliced 8-bit vs 4-bit flat 的 gates/synapses/depth/RTL ratio。
5. 若要 depth 更低，換 CLA/parallel-prefix 版本。

---

## 6. 重現

ADD/SUB block 的驗證：

```python
# 8-bit ripple full adder + B inversion
# 65,536 A,B pairs; ADD/SUB 0 errors
```

完整 netlist 尚未產生；本文件是 block-level pilot，避免把估算當成已建網路。

<!-- note-relations:begin -->
<!-- note-relations:state {"v":1,"up":[],"down":["experiments/rcg/RCG_ALU8_NETLIST_FINAL.md"]} -->
## 知識上下文（自動建立）
- **下游（後續／驗證）:** [[RCG_ALU8_NETLIST_FINAL]]
<!-- note-relations:end -->
