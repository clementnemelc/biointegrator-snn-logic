---
type: 結果報告
purpose: 4-bit ALU 能否用平坦 RCG 建出（基準線）
summary: |
  平坦 RCG 做出 4-bit ALU：1,024/1,024 全對，80 gates、475 synapses、depth 3，權重 ±1。
status: active
date: 2026-11-05
produced_by: ["[[rcg_alu4.py]]"]
---
# Phase 1：4-bit ALU 的平坦 RCG

**日期**：2026-11-05  
**任務**：4-bit ALU，4 個 op（ADD / AND / OR / XOR），2-bit select  
**規模**：10 inputs、4 outputs、1,024 rows  
**方法**：平坦 RCG（初始 `f=0`；每個 output bit 做 maximal cubes + greedy/MILP cover + OR 組裝）

---

## 0. 結果

| 指標 | 值 |
|---|---:|
| inputs | 10（A0–A3, B0–B3, op0–op1） |
| outputs | 4 |
| rows | 1,024 |
| 正確率 | **1,024 / 1,024** |
| cube gates | **76** |
| OR gates | 4 |
| 總 gates | **80** |
| neurons | **90** |
| synapses | **475** |
| 深度 | **3**（input → cube → OR） |
| \(T_{\min}\) | **3** |
| 權重 | **±1（1-bit）** |
| threshold | 1–6（3-bit） |
| fan-in | 3–8 |
| 執行時間 | **0.48 s** |

**Phase 1 管線與正確性驗證通過。**

---

## 1. ALU 定義

輸入位順序：

```
x0..x3   = A0..A3（LSB first）
x4..x7   = B0..B3
x8,x9    = op0,op1
```

op：

| op1 op0 | 功能 |
|---|---|
| 0 0 | ADD：`(A+B) & 0xF` |
| 0 1 | AND：`A & B` |
| 1 0 | OR：`A | B` |
| 1 1 | XOR：`A ^ B` |

輸出 4 bits（`R0..R3`，LSB first），沒有 carry output。

---

## 2. 每個 output bit 的覆蓋

| bit | \|E\| | maximal cubes | greedy | MILP | selected | gates（cube+OR） |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 512 | 7 | 6 | 6 | 6 | 7 |
| P1 | 512 | 11 | 10 | 10 | 10 | 11 |
| P2 | 512 | 21 | 20 | 20 | 20 | 21 |
| P3 | 512 | 41 | 40 | 40 | 40 | 41 |
| **合計** | — | 80 | 76 | **76** | **76** | **80** |

- MILP 和 greedy 在每個 bit 都得到相同 cube 數；這個 instance 的 cover 很容易。
- 76 個 selected cubes 全部 unique；沒有跨 bit 共享 cube。
- Synapses：cube fan-in 399 + OR fan-in 76 = **475**。

---

## 3. Fan-in 分布（76 個 cube gates）

| literals k | cubes |
|---:|---:|
| 3 | 14 |
| 4 | 8 |
| 5 | 15 |
| 6 | 27 |
| 7 | 8 |
| 8 | 4 |

- 最大 fan-in 8，沒有 9 或 10 個 literals 的 cube。
- 多數 cube 是 5–6 literals；這表示 flat RCG 傾向用中等寬度的 AND cube 覆蓋 ALU 的 1-set。

---

## 4. 每個 op 的閘數（flat 網路內）

| op | active cubes | exclusive cubes |
|---|---:|---:|
| ADD（op=0） | **60** | **11** |
| AND（op=1） | **15** | **4** |
| OR（op=2） | **50** | **4** |
| XOR（op=3） | **8** | **0** |

定義：

- **active**：cube 的 op literals 允許該 op（沒固定 op bits，或固定成該 op），所以在該 op 的輸入下可能發火；
- **exclusive**：cube 的兩個 op bits 都固定成該 op，只屬於該 op。

注意：

- active 的總和（133）大於 76，因為 shared cubes 被多個 op 重複計算。
- ADD 的 active 最多（60），因為加法需要最多不同進位/資料組合。
- XOR 只有 8 個 active、0 個 exclusive：XOR 的 1-set 幾乎都由「不固定 op bits」的 cube 覆蓋，這些 cube 也同時服務其他 op。

---

## 5. 與手寫 RTL 的比值

RTL gate-count 模型（2-input gates）：

| 元件 | gate 數 |
|---|---:|
| 4-bit ripple-carry ADD（4 × 5） | 20 |
| 4-bit AND / OR / XOR（各 4） | 12 |
| 4:1 mux × 4 bits（3 × 2:1 mux/bit，每個 3 gates） | 36 |
| **合計** | **68** |

比較：

| 指標 | RCG | RTL 估計 | 比值 |
|---|---:|---:|---:|
| threshold gates | 80 | 68 | **1.18×** |
| 2-input-equivalent gates | 395 | 68 | **5.81×** |

- **1.18×**：如果把 RCG 的每個 multi-input cube gate 當成一個 threshold gate，總數只比 RTL 的 2-input gate 估計多 18%。
- **5.81×**：如果把每個 cube 展開成 \(k-1\) 個 2-input AND、每個 OR 展開成 \(c-1\) 個 2-input OR，則需要 395 個 2-input gates，是 RTL 的 5.81 倍。
- 差別來自「gate 的定義」：RCG 的 cube gate 是 **multi-input threshold gate**，不是 2-input NAND/AND；兩個比值都成立，但意義不同。

**Caveat**：68 是簡單的 ripple-carry + 4:1 mux 估計，不是實際 synthesis 結果；沒有 carry-lookahead、shared adder、tri-state、或製程優化。比值是指標，不是絕對硬體成本。

---

## 6. 觀察

1. **Flat RCG 完全可行**：10 inputs、1,024 rows，0.48 秒完成，100% 正確。
2. **Cover 很容易**：MILP 沒有比 greedy 更好；76 個 cubes 就是 selected。
3. **加法主導複雜度**：ADD active 60 個 cubes，P3（MSB）單獨就要 40 個 cubes。
4. **XOR 幾乎完全共享**：0 個 exclusive cubes；XOR 的電路被其他 op 的 cubes 覆蓋。
5. **深度只有 3**：input → cube → OR；沒有 carry chain 的深度，代價是較寬的 cube（fan-in 5–8）。

---

## 7. Phase 2 的注意事項

Phase 2 是 8-bit ALU、8 ops、3-bit select：

- inputs = 8 + 8 + 3 = **19**
- rows = \(2^{19}\) = **524,288**
- 平坦 RCG 的 cube 枚舉與 MILP 會大幅變慢；需要：
  - bit-parallel cube 枚舉；
  - 或 decomposition（3→8 decode + 8 個 subnet + 8:1 mux）；
  - 或按 output bit 分開處理。
- Phase 2 的比較應該同時報：
  - 平坦 RCG 的 gates/synapses/depth；
  - decomposed RCG 的 gates/synapses/depth；
  - mux/decode 的成本；
  - 與 Phase 1 的 scaling。

Phase 3（MUL 16-bit output 或 instruction decode）再量規模與精度。

---

## 8. 重現與輸出

```bash
python biointergator-v2/experiments/rcg/rcg_alu4.py
```

輸出：

- `_v2_smoke/rcg_alu4/result.json`
- `_v2_smoke/rcg_alu4/network_v2.json`（schema v2，round-trip 1,024/1,024）
- `biointergator-v2/experiments/rcg/rcg_alu4.py`

```
Phase 1 flat RCG: 76 cubes + 4 OR, 90 neurons, 475 synapses, T=3, 1024/1024, 0.48 s
```
