---
type: 結果報告
purpose: 同一 4-bit ALU：分解式 vs 平坦式 RCG 比較
summary: |
  分解式 116 gates／452 synapses／depth 5，平坦式 80／475／depth 3。分解式只少 23 synapses，其餘指標平坦式全勝。
status: active
date: 2026-11-05
produced_by: ["[[rcg_alu4_decomposed.py]]"]
cites: ["[[RCG_ALU_PHASE1]]"]
---
# Phase 1 校準：4-bit ALU 分解式 RCG vs 平坦式 RCG

**日期**：2026-11-05  
**任務**：4-bit ALU（ADD/AND/OR/XOR，2-bit select），10 inputs、4 outputs、1,024 rows  
**目的**：在同一个 truth table 上比較「分解式 RCG」與「平坦式 RCG」的 gates、neurons、synapses、depth、latency、fan-in、RTL 比值。

---

## 0. 結果總表

| 指標 | 平坦 RCG | 分解式 RCG | 差異 |
|---|---:|---:|---:|
| 正確率 | 1,024/1,024 | **1,024/1,024** | 相同 |
| 總 gates | **80** | 116 | +36（+45%） |
| neurons | **90** | 126 | +36（+40%） |
| synapses | 475 | **452** | −23（−4.8%） |
| 深度（neuron layers） | **3** | 5 | +2 |
| \(T_{\min}\) | **3** | 5 | +2 ticks（1.67×） |
| 權重 | ±1（1-bit） | ±1（1-bit） | 相同 |
| max fan-in | 8 | **6** | −2 |
| 執行時間 | **0.48 s** | 0.77 s | +0.29 s |
| RTL ratio（threshold gates / 68） | **1.18×** | 1.71× | 較差 |
| RTL ratio（2-input equivalent / 68） | 5.81× | **4.94×** | 較好 |

**結論：分解式只在 synapse 數（−4.8%）與 2-input-equivalent gates（−14.9%）略勝；平坦式在 gates、neurons、深度、延遲上全面勝出。**

---

## 1. 分解式結構

```
10 inputs
  ├── 4 op subnets（只用 A,B 的 8 inputs）
  │     ADD / AND / OR / XOR
  │     每個 subnet 都是 cube cover + OR（depth 2）
  └── 4:1 mux（2-bit op select）
        每個 output bit：4 個 op-gated AND terms + OR
```

### 1.1 每個 op 的 subnet

| op | cubes per bit（P0,P1,P2,P3） | cubes | subnet OR | subnet gates |
|---|---|---:|---:|---:|
| ADD | 2, 6, 16, 36 | 60 | 4 | **64** |
| AND | 1, 1, 1, 1 | 4 | 4 | **8** |
| OR | 2, 2, 2, 2 | 8 | 4 | **12** |
| XOR | 2, 2, 2, 2 | 8 | 4 | **12** |
| **合計** | — | **80** | 16 | **96** |

- ADD 的 P3（MSB）需要 36 個 cubes，是最大宗。
- AND/OR/XOR 每個 output bit 只需 1–2 個 cubes。

### 1.2 Mux

每個 output bit：

- 4 個 op-gated AND terms：
  - `op==0 AND subnet0`
  - `op==1 AND subnet1`
  - `op==2 AND subnet2`
  - `op==3 AND subnet3`
- 1 個 4-input OR。

Mux 成本：

- 16 個 AND gates（4 bits × 4 ops）
- 4 個 OR gates
- 20 gates
- 64 synapses（16×3 + 4×4）

### 1.3 時序對齊

Subnet 的 OR 在 tick 3 發火；mux 的 AND 需要同時收到：

- subnet output（tick 3，synapse delay 1 → tick 4）
- op bits（input tick 1）

所以 op→mux term 的 synapse 設 **delay 3**，讓 op bits 也在 tick 4 到達。  
Mux AND 在 tick 4 發火，mux OR 在 tick 5 發火。

因此：

- neuron layers = 5（input → subnet cube → subnet OR → mux AND → mux OR）
- \(T_{\min}=5\)

如果不做 delay 對齊，op bits 在 tick 2 到達、subnet 在 tick 4 到達，LIF 的 leak 會讓 mux AND 無法同時積分，正確率只有 0.625/0.346。

---

## 2. Fan-in 分布

分解式的 80 個 subnet cubes：

| literals k | cubes |
|---:|---:|
| 1 | 8 |
| 2 | 14 |
| 3 | 4 |
| 4 | 18 |
| 5 | 28 |
| 6 | 8 |

- 最大 fan-in 6（比平坦的 8 小）。
- 有 8 個 1-literal cubes（AND/OR 的單 bit 條件）。
- 平坦式：3–8 literals，multitude 在 5–6。

---

## 3. Synapse 分解

| 元件 | synapses |
|---|---:|
| subnet cube fan-in | 308 |
| subnet OR fan-in | 80 |
| mux AND（16 × 3） | 48 |
| mux OR（4 × 4） | 16 |
| **合計** | **452** |

平坦式：

| 元件 | synapses |
|---|---:|
| cube fan-in | 399 |
| OR fan-in | 76 |
| **合計** | **475** |

分解式少了 23 條，原因是 AND/OR/XOR 的 subnet cubes 很淺（多為 1–2 literals），但 mux 又加了 64 條。

---

## 4. 為什麼平坦式在 gates/latency 勝出

1. **Flat 共享 cubes**：76 個 cubes 直接覆蓋 4 個 output bits；分解式把它們拆成 4 個 subnet（80 cubes）再加 mux。
2. **Flat 沒有 mux**：少 20 個 mux gates、64 條 mux synapses。
3. **Flat 只有 3 layers**：input → cube → OR；分解式有 5 layers，且需要 delay 對齊。
4. **Flat 的 cube fan-in 較大**（5–8），所以 synapse 較多；分解式用較窄的 subnet cubes + mux，synapse 略少。

這是典型的 **area–latency trade-off**：

- Flat：較多 synapse、較少 gates/neurons、\(T=3\)。
- Decomposed：較少 synapse、較多 gates/neurons、\(T=5\)。

---

## 5. 與 RTL 的比值

RTL 估計仍是 68 個 2-input gates（ripple-carry ADD 20 + AND/OR/XOR 12 + 4:1 mux 36）。

| 指標 | 平坦 | 分解式 |
|---|---:|---:|
| threshold gates | 80 | 116 |
| threshold / RTL | 1.18× | 1.71× |
| 2-input equivalent | 395 | 336 |
| 2-input / RTL | 5.81× | 4.94× |

- 若把 multi-input threshold gate 當一個 gate：平坦式較接近 RTL（1.18×）。
- 若展開成 2-input gates：分解式較省（4.94× vs 5.81×），因為 subnet cubes 較窄。
- 兩者都不是實際 synthesis 結果；比值是指標。

---

## 6. Phase 1 校準結論

1. **4-bit ALU 平坦 RCG 是更好的預設**：gates、neurons、深度、延遲都勝；只輸 23 條 synapse。
2. **分解式可作為 Phase 2 的 tractability 方案**：8-bit 平坦可能太大，分解式可以用 per-op MILP 控制規模。
3. **Phase 2 必須同時報**：
   - flat bitset 枚舉的 gates/synapses/depth；
   - decomposed per-op MILP 的 gates/synapses/depth；
   - mux/decode 成本；
   - 與 Phase 1 的 scaling。
4. **Delay 對齊是必要實作細節**：分解式若不做 delay，mux 的 LIF 積分會失敗；平坦式沒有這個問題。

---

## 7. 重現與輸出

```bash
python biointergator-v2/experiments/rcg/rcg_alu4.py             # flat: 80 gates / 475 synapses / T=3
python biointergator-v2/experiments/rcg/rcg_alu4_decomposed.py  # decomposed: 116 gates / 452 synapses / T=5
```

輸出：

- `_v2_smoke/rcg_alu4_decomposed/result.json`
- `biointergator-v2/experiments/rcg/rcg_alu4_decomposed.py`

```
Flat:       80 gates, 90 neurons, 475 synapses, depth 3, T=3, 1024/1024
Decomposed: 116 gates, 126 neurons, 452 synapses, depth 5, T=5, 1024/1024
```
