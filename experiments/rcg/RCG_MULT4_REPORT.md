---
type: 結果報告
purpose: 用 RCG cube＋MILP 建 4×4 乘法器 SNN（ALU 系列的方法背景）
summary: |
  RCG cube+MILP 建出 4×4 乘法器，256/256 全對、T=3、942 synapses；LP merge 後降到 739 synapses、114 gates。
status: active
date: 2026-11-05
produced_by: ["[[rcg_mult4.py]]", "[[rcg_lp_merge.py]]", "[[rcg_prune.py]]"]
todo: 方法依據「RCG-殘差覆蓋生長-規格書.md」位置待確認
---
# RCG 建造 4×4 乘法 SNN：cube + MILP 覆蓋結果

**日期**：2026-11-05  
**方法**：`RCG-殘差覆蓋生長-規格書.md` 第 4 節（4.2 最大立方、4.4 MILP 最小覆蓋、4.5 OR 組裝）  
**初始網路**：常數 0（`f(x)=0`）  
**任務**：4×4 unsigned multiplier，8 inputs、8 outputs、256 patterns

---

## 0. 結果

| 指標 | RCG cube+MILP | **RCG + LP merge（4.3）** | Teacher（189 features） | Hand-wired V1 |
|---|---:|---:|---:|---:|
| \(T_{\min}\) | 3 | **3** | 3 | 11 |
| 正確率 | 256/256 | **256/256** | 256/256 | 256/256 |
| hidden gates | 144 cubes | **106** | 189 features | 92 hidden |
| OR gates | 8 | 8 | 8 | — |
| 總 gates | 152 | **114** | 197 | — |
| neurons | 160 | **122** | 205 | 108 |
| synapses | 942 | **739** | 1,094 | 223 |
| 權重 | ±1（1-bit） | max \|w\|=30（6-bit） | \(q=0.25\)、6-bit | 0.05 步長、7-bit |
| output fan-in | 1–36（OR） | 1–26（OR） | 稀疏讀出 395 非零 | 1–3 |

**LP merge 把 144 cubes 壓到 106 個 threshold gates：739 synapses / 122 neurons / 8-bit 以下，仍是 \(T=3\)、256/256。**  
比 teacher 少 32.5% 突觸、40.5% neurons；比 cube-only 少 21.6% 突觸、23.8% neurons。

---

## 1. 方法：第 4 節的哪幾步

### 1.1 初始網路與誤差集

初始 `f=0`，所以每個 output bit 的誤差集就是它的 1-set：

\[
E_b=\{x: g_b(x)=1\}
\]

因為 `f=0`，只有漏報 \(E^+\)，沒有誤報，所以組裝用：

\[
f'_b = P_b = \bigvee_{c\in \text{cover}(E_b)} c(x)
\]

### 1.2 最大立方（4.2）

對每個 `x ∈ E_b`，從「所有變數都固定」開始，逐一嘗試放寬 literal；只要放寬後的 cube 仍然完全落在 \(E_b\) 內，就保留。  
去重、移除被其他 cube 包含的 cube。

### 1.3 貪婪與 MILP 覆蓋（4.2 / 4.4）

- Greedy：每輪選覆蓋最多未覆蓋 \(E_b\) 點的 cube；平手時選 literal 數少、再選字典序小。
- MILP：

\[
\min\sum_i z_i
\quad\text{s.t.}\quad
\forall x\in E_b:\ \sum_{i:x\in c_i} z_i\ge1,\quad z_i\in\{0,1\}
\]

用 SciPy `milp`（HiGHS）解；若 MILP 不比 greedy 差，就用 MILP。

### 1.4 Cube → threshold gate（4.5）

Cube 的 literals 是 \(x_i=v_i\)。實作為：

- \(v_i=1\)：weight \(+1\)
- \(v_i=0\)：weight \(-1\)
- threshold = **正 literal 的數量**（不是 spec 寫的 \(k\)）

例如 cube `x0=0, x1=1`：weights \((-1,+1)\)、threshold 1；只有 \((0,1)\) 會發火。

> **Spec 歧義**：第 4.2 節寫「threshold \(\theta=k\)」。這對含 0-literal 的 cube 是錯的：`x0=0` 的 cube 若 \(\theta=1\) 永遠不會發火。本實作用 \(\theta=\#\{v_i=1\}\)，並用窮舉驗證；所有 cube 都沒有 \(\theta=0\)（1-set 不含全零點），所以引擎的「threshold 必須 >0」也成立。

### 1.5 OR 組裝

每個 output bit 的 selected cubes 接到一個 OR gate：

- OR gate：weights 全部 1、threshold 1。
- 若某 bit 只有一個 cube，仍然經過 OR gate（維持統一深度）。
- Cube gates 在 depth 1、OR gates 在 depth 2 → \(T=3\)（input tick 1 → cube tick 2 → output tick 3）。

---

## 2. 每個 output bit 的覆蓋結果

| bit | \|E\| | maximal cubes | greedy | MILP | selected |
|---|---:|---:|---:|---:|---:|
| P0 | 64 | 1 | 1 | 1 | 1 |
| P1 | 96 | 4 | 4 | 4 | 4 |
| P2 | 112 | 13 | 9 | 9 | 9 |
| P3 | 120 | 42 | 31 | 31 | 31 |
| P4 | 100 | 42 | 36 | 36 | 36 |
| P5 | 88 | 36 | 34 | 32 | 32 |
| P6 | 66 | 22 | 22 | 22 | 22 |
| P7 | 32 | 9 | 9 | 9 | 9 |
| **合計** | 678 | 169 | 146 | **144** | **144** |

- MILP 只在 P5 比 greedy 少 2 個 cube；其他 bit greedy 已達 MILP 的數量。
- 144 個 cube gates 沒有跨 bit 重複使用（unique = 144）。
- Synapses：cube fan-in 總和 798 + OR fan-in 總和 144 = **942**。

### 2.5 LP merge（4.3）再壓到 106 gates

對每個 bit，重複嘗試把兩個 gate 換成一個 threshold gate：

- \(P\) = 兩個 gate 在 \(E_b\) 上的點聯集；
- \(N = E_b^c\)；
- 解 LP：\(P\) 要 \(\ge1\)、\(N\) 要 \(\le-1\)；
- 用 `Fraction` 整數化，窮舉驗證；
- 只有在 **synapse 數不增加**時接受。

| bit | cubes | merged gates | merges |
|---|---:|---:|---:|
| P0 | 1 | 1 | 0 |
| P1 | 4 | 2 | 2 |
| P2 | 9 | 6 | 3 |
| P3 | 31 | 26 | 5 |
| P4 | 36 | 25 | 11 |
| P5 | 32 | 21 | 10（+1 redundancy） |
| P6 | 22 | 16 | 6 |
| P7 | 9 | 9 | 0 |
| **合計** | **144** | **106** | **37 + 1 redundancy** |

> P5 的 32→21 是 10 次 LP merge 加 1 次 redundancy 化簡；總共移除 38 個 gates。

- 106 hidden gates + 8 OR = **114 gates**、**122 neurons**、**739 synapses**。
- 每 bit gate 數：1 / 2 / 6 / 26 / 25 / 21 / 16 / 9。
- Fan-in：hidden 最多 8、OR 最多 26；隱藏 fan-in 總和 633，OR fan-in 總和 106。
- 權重範圍：max \(|w|=30\)、max \(\theta=30\)，約 **6-bit signed**（不再是 ±1）。
- 引擎回放：**256/256、\(T=3\)**；V2 JSON round-trip 也 100%。

---

## 3. 與 teacher / hand-wired 的比較

| 指標 | Hand-wired V1 | Teacher（189 features） | RCG cube | **RCG + LP merge** |
|---|---:|---:|---:|---:|
| \(T_{\min}\) | 11 | 3 | 3 | **3** |
| neurons | 108 | 205 | 160 | **122** |
| synapses | **223** | 1,094 | 942 | **739** |
| gates | — | 197 | 152 | **114** |
| weight precision | 0.05 功能步長、7-bit | \(q=0.25\)、6-bit | **±1（1-bit）** | max \|w\|=30、6-bit |
| output fan-in | 1–3 | 稀疏讀出 | 1–36（OR） | 1–26（OR） |
| accuracy | 100% | 100% | 100% | **100%** |

- LP-merged 比 teacher **少 355 條突觸（−32.5%）**、少 83 個 neurons（−40.5%）、少 83 個 gates。
- LP-merged 比 cube-only **少 203 條突觸（−21.6%）**、少 38 個 neurons（−23.8%）、少 38 個 gates。
- LP-merged 比 hand-wired 多 3.31× 突觸、多 1.13× neurons，但快 3.67×；權重 6-bit，比 hand-wired 的 7-bit 簡單。
- 代價：LP merge 的權重從 ±1 變成 max \|w\|=30；若「1-bit 權重」比「少 203 條突觸」重要，cube-only 仍是更好的選擇。

---

## 4. 為什麼 RCG 可以，局部規則不行？

RCG 不是 local plasticity；它是：

1. **用完整真值表**算出 \(E_b\)（256 個 pattern）；
2. 枚舉所有 maximal cubes；
3. 用 **set-cover MILP** 全域選最少 cube；
4. 用 OR 把 patch 組起來。

這些步驟需要全域的 \(E_b\)、cube 結構與組合最佳化；局部規則（STDP/三因子）只有 spike 相關與 scalar reward，看不到「哪個 cube 覆蓋哪些 error 點」，也無法保證 8 個 bit 的 256 個 pattern 同時正確。RCG 的 106 gates（LP merge 後）是**覆蓋問題的解**，不是局部權重更新收斂出來的。

---

## 5. 限制

- LP merge 只做了 **兩兩合併**（pairwise），沒有窮舉 3–4 個 cubes 的組合；因此 106 gates 不是已證明的全域最小。
- LP merge 沒有做 **跨 bit 共享**；每個 bit 的 gates 仍是獨立的。
- LP-merged 的權重最大 30（6-bit），比 cube-only 的 ±1 複雜；若硬體只支援 1-bit 權重，cube-only 的 942 條仍是選項。
- OR fan-in 最大 26（P4）；硬體上需要 26-input OR / tree accumulator。
- \(T=3\) 是演算法 ticks，不是硬體延遲。
- 4×4 的 1-set 很小（|E| ≤ 120），所以 cube 枚舉很快；更大的乘法器需要 decomposition。
- Spec 的 \(\theta=k\) 是錯的，本實作偏離為 \(\theta=\#\text{positive literals}\)，已用窮舉驗證。

---

## 6. 重現與輸出

```bash
python biointergator-v2/experiments/rcg/rcg_mult4.py       # cube + MILP: 942 synapses
python biointergator-v2/experiments/rcg/rcg_lp_merge.py   # + LP merge: 739 synapses
```

輸出：

- `_v2_smoke/rcg_mult4/network_v2.json`：cube-only schema-v2 網路（已 round-trip 驗證 100%）。
- `_v2_smoke/rcg_mult4/network.json`：每個 bit 的 cube（mask、value、weights、threshold）與統計。
- `_v2_smoke/rcg_lp_merge/network_v2.json`：LP-merged schema-v2 網路（已 round-trip 驗證 100%）。
- `_v2_smoke/rcg_lp_merge/network.json`：每個 bit 的 merged gates（weights、theta、kind）與統計。
- `biointergator-v2/experiments/rcg/rcg_mult4.py`、`rcg_lp_merge.py`：實作。

```
RCG cube+MILP:  144 cubes + 8 OR, 160 neurons, 942 synapses, T=3, 256/256
RCG + LP merge: 106 gates + 8 OR, 122 neurons, 739 synapses, T=3, 256/256
```
