---
type: 結果報告
purpose: 完整 8-bit bit-sliced netlist＋524k 列邏輯驗證（depth-13 版）
summary: |
  完整 8-bit bit-sliced netlist：350 gates／968 synapses／depth 13，524,288 列邏輯驗證 0 bad bits。
status: active
date: 2026-11-05
produced_by: ["[[rcg_alu8_netlist.py]]"]
cites: ["[[RCG_ALU8_BITSLICED_PILOT]]", "[[RCG_ALU_BITSLICED_STEP1_2]]"]
---
# 8-bit ALU：完整 bit-sliced netlist + 524k 邏輯驗證

> **後續**：depth-8 版（434 gates / 1,412 synapses / depth 8 / T=9）見 `RCG_ALU8_NETLIST_DEPTH8.md`。本文保留 depth-13 版作為對照。

**日期**：2026-11-05  
**方法**：threshold-gate netlist（cube / OR / majority3），bitset 邏輯驗證  
**規模**：19 inputs、8 outputs、\(2^{19}=524{,}288\) rows

---

## 0. 結果

| 指標 | 值 |
|---|---:|
| gates | **350** |
| synapses | **968** |
| depth（neuron layers） | **13** |
| \(T\)（estimate） | **14** |
| gates / bit | **43.75** |
| synapses / bit | 121 |
| weight bits | **1（±1）** |
| max fan-in | 9 |
| 邏輯驗證 | **0 bad bits / 524,288 rows** |
| 執行時間 | 0.35 s |

**完整 netlist 已建構，且 524,288 列全數正確。**

---

## 1. 結構

```
19 inputs
  ├── 8-bit carry-lookahead adder / subtractor（flat OR-of-AND carries）
  ├── bitwise AND / OR / XOR
  ├── 3-stage barrel shifter（SLL / SRL）
  ├── 3-input RCG signed SLT
  └── 8:1 mux per output bit
```

### 1.1 Block depths

| block | depth |
|---|---:|
| ADD/SUB | 9 |
| SLL | 6 |
| SRL | 3 |
| SLT | 11 |
| final 8:1 mux | **13** |

臨界路徑是：

```
SLT (11) -> final mux (2) = 13
```

ADD/SUB 是 9；SLL 6；SRL 3。  
所以 depth ≤8 的目標 **沒有達成**。

---

## 2. 為什麼 depth 是 13，不是 ≤8

1. **SUB 的 B inversion** 先加一層 XOR，讓 carry chain 的起點變深。
2. **flat CLA 的 carry terms** 需要 \(g_j\land p_{j+1..i}\)，再由 OR 合成；深度約 6–7。
3. **SLT 由 \(A-B\) 的 sign 計算**，因此 inherit adder 的深度（11）。
4. **final 8:1 mux** 再加 2 層。
5. **shifter** 本身 3 stages × mux 2 層 = 6；不是最深，但已佔掉一半預算。

要達到 depth ≤8，需要：

- adder/SLT ≤6 層；
- final mux ≤2 層；
- 但 shifter 已經 6 層，還要加 final mux，所以 full ALU 的下界至少 8；目前 adder/SLT 超標。

這不是接線錯誤，而是 **ripple-style carry terms + SLT 的結構性深度**。

---

## 3. Fan-in 分布

| literals / inputs | gates |
|---:|---:|
| 2 | 249 |
| 3 | 9 |
| 4 | 64 |
| 5 | 6 |
| 6 | 5 |
| 7 | 11 |
| 8 | 4 |
| 9 | 2 |

- 大多數 gates 是 2-input（249 個）。
- 最大 fan-in 9（CLA carry term / mux OR）。
- 權重全部 ±1；threshold 為 literal 數或 majority 2。

---

## 4. Pareto 表

| 版本 | gates | gates/bit | synapses | depth | T | 狀態 |
|---|---:|---:|---:|---:|---:|---|
| Flat 4-bit | 80 | 20 | 475 | 3 | 3 | exact |
| **Flat 4-bit + LP** | **40** | **10** | **257** | **3** | **3** | exact |
| Decomposed 4-bit | 116 | 29 | 452 | 5 | 5 | exact |
| **Sliced 4-bit** | **64** | **16** | **180** | **8** | **9** | exact |
| **Sliced 8-bit（本 netlist）** | **350** | **43.75** | **968** | **13** | **14** | **exact, 524k verified** |
| RTL 8-bit baseline（估） | ~456（2-input） | ~57 | — | — | — | rough model |

### 正規化觀察

- flat 4-bit LP：**10 gates/bit**
- sliced 4-bit：**16 gates/bit**
- sliced 8-bit：**43.75 gates/bit**

8-bit 的 gates/bit 是 4-bit sliced 的 **2.7×**，主要來自：

- shifter：3 stages × 8 bits × 2（SLL/SRL）
- 8:1 mux：8 bits × 8 ops
- CLA carry terms：高 fan-in OR-of-AND

---

## 5. 與 RTL 的比值

RTL 8-bit 估計（2-input gates）：

| 元件 | gates |
|---|---:|
| 8-bit ripple ADD | 40 |
| SUB B inversion | 32 |
| AND/OR/XOR | 48 |
| SLT comparator | 24 |
| SLL/SRL barrel shifter | 144 |
| 8:1 mux | 168 |
| **合計** | **~456** |

比較：

| 指標 | threshold netlist | RTL 8-bit |
|---|---:|---:|
| gates | 350 | ~456 |
| gates/bit | 43.75 | ~57 |
| 2-input-equivalent 下限 | \(968-350=618\) | 456 |

- 以 threshold gate 計，350 < 456（0.77×）。
- 以 2-input lower bound 計，618 > 456（1.36×）。
- 差別來自 multi-input threshold gates：它們在 gate level 很省，但展開成 2-input 會變多。
- 456 是 rough model，不是 synthesis 結果。

---

## 6. 限制

- depth / \(T\) 是 netlist 最長路徑，不是 engine 回放；實際 SNN \(T\) 還要加 synapse delay 與 readout。
- 權重 ±1，但 fan-in 到 9；hardware 需要 9-input threshold gate 或 tree。
- 沒有 LP merge；若對 8-bit netlist 做 LP merge，gates 可能再降，但權重會變大。
- depth ≤8 的目標未達成；目前是 13。
- RTL baseline 是估計，不是 synthesized gate count。

---

## 7. 輸出

- `_v2_smoke/rcg_alu8_netlist/result.json`
- `biointergator-v2/experiments/rcg/rcg_alu8_netlist.py`
- 邏輯驗證：8 個 output bitset 與 expected bitset 完全相等，`bad_bits=0`。

```
8-bit ALU netlist: 350 gates, 968 synapses, depth 13, T=14, 0/524,288 errors
```

<!-- note-relations:begin -->
<!-- note-relations:state {"v":1,"up":["experiments/rcg/RCG_ALU8_BITSLICED_PILOT.md","experiments/rcg/RCG_ALU_BITSLICED_STEP1_2.md"],"down":["experiments/rcg/RCG_ALU8_NETLIST_DEPTH8.md"]} -->
## 知識上下文（自動建立）
- **上游（前置／原因）:** [[RCG_ALU8_BITSLICED_PILOT]], [[RCG_ALU_BITSLICED_STEP1_2]]
- **下游（後續／驗證）:** [[RCG_ALU8_NETLIST_DEPTH8]]
<!-- note-relations:end -->
