---
type: 結果報告
purpose: FA 改 threshold carry、4-bit sliced 精確計數、Pareto 更新
summary: |
  FA 的 carry 改成 1 個 threshold gate 後，FA 從 9 gates／25 synapses 降到 6／19；4-bit bit-sliced 完成精確計數。
status: history
date: 2026-11-05
cites: ["[[RCG_ALU8_BITSLICED_PILOT]]"]
todo: 產生腳本不明，待補 produced_by
---
# 8-bit ALU bit-sliced：Step 1–2 與 Pareto 更新

> **後續**：完整 netlist 已完成。depth-13 版 350/968/depth 13；depth-8 版 434/1,412/depth 8。見 `RCG_ALU8_NETLIST_FINAL.md` 與 `RCG_ALU8_NETLIST_DEPTH8.md`。

**日期**：2026-11-05  
**狀態**：Step 1（FA threshold）與 Step 2（4-bit bit-sliced）已完成 exact block counts；Step 3（CLA/prefix）為 estimate；完整 netlist + 524k 驗證尚未接線。

---

## 1. Step 1：FA 改成 threshold 版

原本的 full adder 用 RCG cube + OR：

- sum（XOR3）：4 cubes + OR = 5 gates、16 synapses、depth 2
- carry（majority3）：3 cubes + OR = 4 gates、9 synapses、depth 2

改成 threshold：

- **carry = 1 個 threshold gate**：weights \(1,1,1\)、threshold 2 → **1 gate、3 synapses、depth 1**
- sum 仍是 XOR3：5 gates、16 synapses、depth 2

| FA 版本 | gates | synapses | depth |
|---|---:|---:|---:|
| 舊（cube carry） | 9 | 25 | 2 |
| **threshold carry** | **6** | **19** | **2（sum）／1（carry）** |

### 8-bit ADD/SUB 重算

| 元件 | gates | synapses |
|---|---:|---:|
| 8 × FA（sum 5 + carry 1） | 48 | 152 |
| 8 × XOR（SUB 的 B inversion） | 24 | 48 |
| **ADD/SUB 合計** | **72** | **200** |

- ADD 深度：carry chain 8 + sum 2 = **10 層**。
- SUB 深度：B inversion 1 + carry chain 8 + sum 2 = **11 層**。
- 舊版：96 gates、248 synapses、depth 17。  
  **threshold carry 讓 gates −25%、synapses −19%、depth −6～7 層。**

---

## 2. Step 2：4-bit bit-sliced scaling point

4-bit ALU（ADD/AND/OR/XOR，2-bit select）：

| block | gates | synapses | depth |
|---|---:|---:|---:|
| 4-bit ripple ADD（4 FA×6） | 24 | 76 | 6 |
| AND / OR / XOR（4 bits） | 20 | 40 | 2 |
| 4:1 mux（4 bits × 5 gates） | 20 | 64 | 2 |
| **合計** | **64** | **180** | **8** |

- gates per bit：\(64/4=16\)。
- \(T\) 約 9（adder 6 + mux 2 + input）。
- 對照：
  - 4-bit flat + LP merge：40 gates、257 synapses、depth 3、\(T=3\)、**10 gates/bit**。
  - 4-bit decomposed（16-input per-op）：116 gates、452 synapses、depth 5、**29 gates/bit**。

---

## 3. Step 3：8-bit CLA/prefix（estimate）

目標 depth ≤ 8。

Kogge-Stone 8-bit prefix adder：

- generate \(g_i=a_i\land b_i\)：1 gate/bit
- propagate \(p_i=a_i\oplus b_i\)：3 gates/bit
- 3 個 prefix stages，每 stage 約 4–8 個 combine cells
- combine cell：\(G=g\lor(p\land g')\)（2 gates）、\(P=p\land p'\)（1 gate）
- final sum：\(s_i=p_i\oplus c_i\)（3 gates/bit）

估計：

- CLA 本身約 **80–110 gates**，depth 6–7。
- 8 個 ops 加上 shifter/comparator/mux 後，全 ALU 約 **128–176 gates**（16–22 gates/bit）。
- depth 目標 ≤8，但 shifter（3 stages × mux depth 2）與 final mux 可能讓 depth 到 9–10；需要把 mux 壓成 1 層或共用。

---

## 4. Pareto 表（目前可用數字）

| 版本 | gates | gates/bit | synapses | depth | \(T\) | 狀態 |
|---|---:|---:|---:|---:|---:|---|
| Flat 4-bit | 80 | 20 | 475 | 3 | 3 | exact |
| **Flat 4-bit + LP** | **40** | **10** | **257** | **3** | **3** | exact |
| Decomposed 4-bit | 116 | 29 | 452 | 5 | 5 | exact |
| **Sliced 4-bit** | **64** | **16** | **180** | **8** | **9** | exact block count |
| **Sliced 8-bit ripple** | **354** | **44.25** | **924** | **13** | **14** | estimate |
| Sliced 8-bit CLA | 128–176 | **16–22** | — | **≤8** | **≤9** | estimate |
| RTL 8-bit baseline | 約 300–450（2-input） | — | — | — | — | rough estimate |

8-bit sliced ripple 的 354 gates 是：

- ADD/SUB 72
- AND/OR/XOR 56
- SLL/SRL 144
- SLT 10
- 8:1 mux 72

Synapses 924：

- ADD/SUB 200
- AND/OR/XOR 96
- SLL/SRL 288
- SLT 20
- mux 320

---

## 5. 觀察

1. **FA threshold carry 是最有效的單點改進**：carry 從 4 gates/9 syn 變成 1 gate/3 syn，ADD/SUB 從 96/248/depth17 降到 72/200/depth10–11。
2. **4-bit sliced 的 gates/bit = 16**，介於 flat LP（10）與 decomposed（29）之間；depth 8、T≈9，比 flat 深很多。
3. **8-bit sliced ripple gates/bit ≈44**，远高於 4-bit sliced 的 16；主要來自 shifter（144 gates）與 mux（72 gates）。
4. **CLA 的價值在 depth，不在 gates**：CLA 8-bit 估計 16–22 gates/bit，depth 可壓到 ≤8，但 gates 比 ripple 少很多？需要完整 netlist 確認。
5. **正規化 gates/bit 比總數更能看出分解代價**：flat 4-bit LP 10/bit、sliced 4-bit 16/bit、sliced 8-bit 44/bit。

---

## 6. 尚未完成

- Step 3 的 CLA 完整 netlist 與 exact gates/synapses/depth。
- 完整 8-bit netlist（ADD/SUB、AND/OR/XOR、SLL/SRL、SLT、8:1 mux）。
- 524,288 rows 的邏輯驗證（bitset，不是 engine 回放）。
- 8-bit RTL baseline 的 exact gate count。

目前 Step 1–2 是 exact block counts；Step 3–5 是 estimate。

<!-- note-relations:begin -->
<!-- note-relations:state {"v":1,"up":[],"down":["experiments/rcg/RCG_ALU8_NETLIST_FINAL.md"]} -->
## 知識上下文（自動建立）
- **下游（後續／驗證）:** [[RCG_ALU8_NETLIST_FINAL]]
<!-- note-relations:end -->
