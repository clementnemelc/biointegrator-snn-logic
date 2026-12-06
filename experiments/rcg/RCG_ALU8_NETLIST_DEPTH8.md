---
type: 結果報告
purpose: 把 8-bit netlist 深度壓到 ≤8，仍 524k 全對
summary: |
  depth 壓到 8（T=9），434 gates／1,412 synapses，524,288 列 0 錯；比 depth-13 版多 24% gates、45.9% synapses。
status: active
date: 2026-11-06
produced_by: ["[[rcg_alu8_netlist_depth8.py]]", "[[rcg_alu8_netlist_depth8_tree.py]]", "[[rcg_alu8_lp_merge_probe.py]]"]
cites: ["[[RCG_ALU8_NETLIST_FINAL]]"]
---
# 8-bit ALU：depth-8 最佳化 netlist

**日期**：2026-11-06  
**目標**：把 8-bit bit-sliced ALU 的 depth 從 13 壓到 ≤8，同時保持 524,288 列全對。  
**結果**：**depth = 8、T = 9、434 gates、1,412 synapses、0 bad bits**。

---

## 0. 結果

| 指標 | depth-13 版 | **depth-8 版** | 差異 |
|---|---:|---:|---:|
| gates | 350 | **434** | +84（+24%） |
| synapses | 968 | **1,412** | +444（+45.9%） |
| depth | 13 | **8** | −5 |
| T（estimate） | 14 | **9** | −5 |
| gates / bit | 43.75 | **54.25** | +10.5 |
| synapses / bit | 121 | 176.5 | +55.5 |
| weight bits | 1 | 1 | 相同 |
| max fan-in | 9 | 15（OR） | +6 |
| 邏輯驗證 | 0/524,288 | **0/524,288** | 相同 |

**depth ≤8 目標達成。**

### 邏輯驗證（524,288 rows）

| op | mismatch bits |
|---|---:|
| ADD | 0 |
| SUB | 0 |
| AND | 0 |
| OR | 0 |
| XOR | 0 |
| SLT | 0 |
| SLL | 0 |
| SRL | 0 |
| **合計** | **0 / 4,194,304 bit checks** |

- 每個 op 是 65,536 rows × 8 output bits = 524,288 bit checks。
- 八個 output bitset 與 expected bitset 完全相等；`bad_bits=0`。
- 這是 bitset 邏輯驗證，不是 SNN engine 回放。

### 後續測試 1：SNN engine 抽樣回放

從 524,288 列抽 1,034 個 pattern（含邊界與隨機），建成 453 neurons / 1,412 synapses / 9 layers 的 SNN：

| T | bit accuracy | case accuracy |
|---:|---:|---:|
| 9 | **1.0000** | **1.0000** |
| 10 | **1.0000** | **1.0000** |

- 確認 **depth 8 對應實際 \(T=9\)**。
- 第一次回放只有 0.6574/0.1586，原因是 multi-input gate 的輸入深度不一致，LIF 的 leak 讓它們無法同時積分。修正方式是每個 synapse 設：

\[
\text{delay}=\max(1,\ \text{gate depth}-\text{input depth})
\]

- 對齊後 T=9 全對。

### 後續測試 2：comparator block 的 LP merge

對 4-bit LT/GT 的 RCG cover 做 pairwise LP merge：

| block | before | after | 節省 |
|---|---:|---:|---:|
| LT4 | 15 gates / 79 syn | **2 gates / 18 syn** | 13 gates / 61 syn |
| GT4 | 15 gates / 79 syn | **2 gates / 18 syn** | 13 gates / 61 syn |

depth-8 netlist 用到三個 4-bit comparator block（LT_low、LT_high、GT_high）。若全部整合：

- gates：434 − 39 = **395**
- synapses：1,412 − 183 = **1,229**
- depth 不變（addsub 6 + mux 2 = 8）

> 這是 block-level LP merge + 投影，尚未重新接線與重驗 524k。

### 後續測試 3：max fan-in 15 OR 改成 tree

把 OR gate 的 fan-in 上限設為 8，超過就拆成 balanced tree：

| 版本 | gates | synapses | depth | T | max fan-in |
|---|---:|---:|---:|---:|---:|
| depth-8（原） | 434 | 1,412 | **8** | **9** | 15 |
| tree OR | 441 | 1,419 | 9 | 10 | **9** |
| 差異 | +7 | +7 | +1 | +1 | −6 |

- fan-in 15 → 9，但 depth 8 → 9、gates +7。
- 若硬體限制 fan-in ≤8，還要再拆 CLA 的 9-input cube；會再增加 depth/gates。
- 以「depth 優先」的目標，tree OR 不是免費的改進。

---

## 1. 兩個關鍵改動

### 1.1 g/p 直接由 op bits 計算，移除 B inversion 層

depth-13 版：

```
sub -> b_eff = B xor sub -> g = A & b_eff, p = A xor b_eff
```

這讓 g/p 的深度多 2 層。

depth-8 版把 `sub = op0 & ~op1` 直接融進 g/p 的 cube：

- \(g_i = A_i \land (B_i \oplus sub)\)
- \(p_i = A_i \oplus B_i \oplus sub\)

用 op literals 直接寫成 cube，g/p 都在 **depth 2**：

| 訊號 | depth |
|---|---:|
| g | 2 |
| p | 2 |
| carry terms | 3 |
| carry OR | 4 |
| sum XOR | 6 |

所以 ADD/SUB block 從 9 降到 **6**。

### 1.2 Direct signed comparator，取代「A−B 的 sign」

depth-13 版：

```
addsub[7] -> slt3 -> final mux
```

SLT 繼承 adder 的深度，變成 11。

depth-8 版用 **4-bit comparator RCG blocks**：

- `LT_low`（低 4 bits）、`LT_high`、`GT_high`：各是 8-input RCG，depth 2。
- `LT8 = LT_high | (LT_low & ~GT_high)`：depth 4。
- signed：`SLT = (A7 & ~B7) | (LT8 & ~(A7 xor B7))`：depth 6。

SLT block 從 11 降到 **6**。

---

## 2. Block depths

| block | depth-13 | **depth-8** |
|---|---:|---:|
| ADD/SUB | 9 | **6** |
| SLL | 6 | 6 |
| SRL | 3 | 3 |
| SLT | 11 | **6** |
| final 8:1 mux | 13 | **8** |

臨界路徑：

```
ADD/SUB (6) -> final mux (2) = 8
SLT (6)     -> final mux (2) = 8
```

shifter 也是 6 + final mux 2 = 8。三條路徑都剛好 8。

---

## 3. 代價

depth 從 13 降到 8 不是免費：

- gates **350 → 434（+24%）**
- synapses **968 → 1,412（+45.9%）**
- max fan-in **9 → 15**（OR gate）

主要成本：

1. g/p 直接 cube 化：每個 bit 的 cube 數增加（特別是 p 的 6 個 cube）。
2. 4-bit comparator RCG：三個 8-input RCG blocks（LT_low、LT_high、GT_high）產生較多 cubes。
3. 最終 mux 的 OR fan-in 增加。

這是典型的 **depth–area trade-off**。

---

## 4. Pareto 表

| 版本 | gates | gates/bit | synapses | depth | T | 權重 | 驗證 |
|---|---:|---:|---:|---:|---:|---|---|
| Flat 4-bit + LP | **40** | **10** | **257** | **3** | **3** | max40 / 7-bit | 1,024 |
| Sliced 4-bit | 64 | 16 | 180 | 8 | 9 | ±1 | block exact |
| Sliced 8-bit depth-13 | 350 | 43.75 | 968 | 13 | 14 | ±1 | 524,288 |
| **Sliced 8-bit depth-8** | **434** | **54.25** | **1,412** | **8** | **9** | ±1 | **524,288** |
| RTL 8-bit（估） | ~456（2-input） | ~57 | — | — | — | — | rough |

### gates/bit

\[
\text{flat 4-bit LP}=10,\quad
\text{sliced 4-bit}=16,\quad
\text{sliced 8-bit depth-13}=43.75,\quad
\text{sliced 8-bit depth-8}=54.25.
\]

depth-8 版的 gates/bit 已接近 RTL 8-bit 的 ~57。

---

## 5. 與 RTL 的比值

| 指標 | depth-8 netlist | RTL 8-bit |
|---|---:|---:|
| threshold gates | 434 | ~456（2-input） |
| gates/bit | 54.25 | ~57 |
| 2-input-equivalent 下限 | \(1412-434=978\) | 456 |

- threshold gate 數：434 < 456（0.95×）。
- 2-input 下限：978 > 456（2.15×）。
- 差別仍是 multi-input threshold gate 的展開成本。

---

## 6. 限制

- depth/T 是 netlist 最長路徑，不是 SNN engine 回放。
- 8-bit 只有 bitset 邏輯驗證；沒有 engine 全回放。
- max fan-in 15 的 OR gate 需要 tree/多級實現；若硬體限制 fan-in，depth 會再增加。
- 沒有對 8-bit 做 LP merge。
- RTL baseline 是 rough model。

---

## 7. 檔案

- `experiments/rcg/rcg_alu8_netlist_depth8.py`
- `experiments/rcg/results/rcg_alu8_netlist_depth8.json`
- 原始 depth-13：`experiments/rcg/rcg_alu8_netlist.py`、`RCG_ALU8_NETLIST_FINAL.md`

```
8-bit depth-8 ALU: 434 gates, 1412 synapses, depth 8, T=9, 0/524,288 errors
```

<!-- note-relations:begin -->
<!-- note-relations:state {"v":1,"up":["experiments/rcg/RCG_ALU8_NETLIST_FINAL.md"],"down":[]} -->
## 知識上下文（自動建立）
- **上游（前置／原因）:** [[RCG_ALU8_NETLIST_FINAL]]
<!-- note-relations:end -->
