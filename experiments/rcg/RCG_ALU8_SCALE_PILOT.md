---
type: 結果報告
purpose: 8-bit 精確 RCG（flat／per-op）是否可行；結論：cube 爆炸不可行
summary: |
  8-bit ADD 一個 op 就有 65,280 個 maximal cubes；flat 8-bit 單一 output bit 有 148,384–170,880 個。精確 RCG 不可行，要改用 bit-sliced。
status: active
date: 2026-11-05
todo: 產生腳本不明，待補 produced_by
---
# Phase 2 規模 pilot：8-bit flat 與 16-input per-op RCG 的爆炸

**日期**：2026-11-05  
**目的**：在投入完整 8-bit ALU 之前，先用 bitset 最大立方枚舉量「平坦 19-input」與「16-input per-op」的 cube 數與時間。  
**方法**：BDD 式 bitset 遞迴，對每個 output bit 枚舉 maximal cubes（不建網路、不解 cover）。

---

## 0. 結論

**8-bit 的精確 RCG 在 gate level 不可行。**

- 8-bit ADD 一個 op 就有 **65,280 個 maximal cubes**（bit0 256 → bit7 32,768）。
- Flat 8-bit ALU 的單一 output bit 就有 **148,384–170,880 個 cubes**；光是枚舉就要 30–38 秒/bit。
- 8 個 ops、8 個 bits 的 cube 總數會到 **百萬級**；set-cover MILP/greedy 與網路建置/回放都不可行。

因此 Phase 2 不能直接用「16-input per-op MILP」或「flat bitset + cover」產出可回放的 8-bit 網路；需要 **bit-sliced decomposition**（full adder / barrel shifter / comparator）或限制 fan-in 的近似法。

---

## 1. 8-bit ADD（16 inputs, 65,536 rows）

對每一個 output bit，用 bitset BDD 枚舉 maximal cubes：

| bit | cubes | BDD nodes | 時間 |
|---:|---:|---:|---:|
| 0 | 256 | 1,023 | 0.01 s |
| 1 | 512 | 2,047 | 0.01 s |
| 2 | 1,024 | 4,095 | 0.02 s |
| 3 | 2,048 | 8,191 | 0.04 s |
| 4 | 4,096 | 16,383 | 0.09 s |
| 5 | 8,192 | 32,767 | 0.17 s |
| 6 | 16,384 | 65,535 | 0.37 s |
| 7 | 32,768 | 131,071 | 0.72 s |
| **合計** | **65,280** | — | **1.43 s** |

成長規律幾乎是：

\[
\text{cubes}(\text{ADD bit }k) \approx 2^{k+8}
\]

- 光是 ADD 一個 op 就 65,280 cubes。
- SUB 的結構與 ADD 相近，量級相同。
- AND/OR/XOR 很小，但 SLT/SLL/SRL 會再加入大量 cubes。
- 8 個 ops 的 subnet cubes 總數很容易超過 **300,000–500,000**。

### 為什麼 per-op MILP 不可行

以 ADD bit7 為例：

- \(E\) 的大小約 32,768；
- candidates = 32,768 cubes；
- 集合覆蓋 MILP 會有 32,768 條 constraints、32,768 個 binary variables；
- 每個 cube 覆蓋多個點，係數矩陣可能有數億非零。

這不是 scipy/HiGHS 在小時間內能解的大小；greedy cover 的 \(O(\text{cubes}\times|E|)\) 也太大。

---

## 2. Flat 8-bit ALU（19 inputs, 524,288 rows）

對 flat ALU 的 output bit 做同樣枚舉：

| bit | cubes | BDD nodes | 時間 |
|---:|---:|---:|---:|
| 0 | **148,384** | 614,373 | 30.75 s |
| 7 | **170,880** | 774,751 | 38.07 s |

- 光是 **一個 bit** 就 15–17 萬 cubes。
- 8 個 bits 合計會超過 **一百萬 cubes**。
- 枚舉時間就要 4–5 分鐘；cover、建網、回放都更大。

Flat 8-bit 的 cube 數比 16-input per-op 更糟，因為它同時包含 8 個 ops 的 select 結構。

---

## 3. 為什麼會爆炸

1. **Maximal cubes 的數量隨 output bit 位置指數成長**：ADD bit \(k\) 的進位條件需要越來越多 literals；maximal cube 數約 \(2^{k+8}\)。
2. **8-bit 有 8 個 output bits**：高位 bit 的 cubes 佔絕大多數。
3. **8 個 ops**：ADD/SUB/SLT/SLL/SRL 都是「高位複雜」的函數，cube 數會疊加。
4. **Flat 加上 3-bit select**：每個 cube 可以固定或不固定 op bits，cube 數再乘上 select 的自由度。

這不是實作效率問題，而是 **maximal-cube DNF 本身在 8-bit 算術上就太大**。

---

## 4. 可行的替代方案

### 4.1 Bit-sliced decomposition（建議）

把 8-bit ALU 拆成小 subnet：

- **ADD/SUB**：8 個 1-bit full adder（3 inputs、2 outputs，carry/sum）；或用 4-bit CLA block。
- **SLT**：用 SUB 的 sign/zero，或 1-bit comparator chain。
- **SLL/SRL**：barrel shifter（3 段 2:1 mux per bit）或 shift-amount decode。
- **AND/OR/XOR**：bitwise。
- **Mux**：8:1 per output bit。

每個 subnet 只有 2–5 inputs，RCG/MILP 很小；整體 gates/synapses 可在可控範圍。  
這也讓「per-op MILP」變成「per-bit/per-block MILP」，符合硬體結構。

### 4.2 限制 fan-in 的近似 RCG

只枚舉 fan-in ≤ \(F\) 的 cubes（例如 \(F=4\) 或 6），用 greedy cover；  
優點是 cube 數可控，缺點是可能無法精確覆蓋高位 ADD/SUB，需要多層或 carry decomposition。

### 4.3 只做 4-bit

4-bit ALU 已經有完整結果（flat 80 gates / 475 synapses；LP merge 40 gates / 257 synapses）。  
8-bit 的結論目前是「精確 RCG 不可行」，不是「沒有網路」。

---

## 5. 對 Phase 2 的建議

若目標是「8-bit ALU 的 gates/synapses/depth 比較」，應該用 **bit-sliced decomposition**，而不是 16-input per-op 或 flat 19-input：

| 方法 | 可行性 | 預期規模 |
|---|---|---|
| Flat 19-input bitset + cover | **不可行**（>1M cubes） | 百萬 gates |
| 16-input per-op MILP | **不可行**（ADD 65k cubes） | 數十萬 gates |
| Bit-sliced decomposition | **可行** | 數千 gates |
| Fan-in-limited approximation | 可能可行 | 取決於 F |

---

## 6. 重現

Pilot 使用 bitset BDD 枚舉（未建網路、未解 cover）。  
ADD 8-bit 的 cube 數與時間如表；flat bit0/bit7 如表。

若要繼續，下一步應該是 **bit-sliced 8-bit ALU**：

1. 建 1-bit full adder subnet（RCG 或直接 gate）；
2. 串成 8-bit ripple/CLA；
3. 建 barrel shifter 與 comparator；
4. 8:1 mux；
5. 量 gates/synapses/depth/weight bits/fan-in/RTL ratio/runtime。

這樣才能得到可回放的 8-bit 網路，而不是百萬 cube 的 DNF。
