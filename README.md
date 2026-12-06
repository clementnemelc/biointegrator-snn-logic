# BioIntegrator：以脈衝神經網路建構並驗證邏輯電路

用最少的神經元與突觸，以脈衝神經網路（SNN）實現數位邏輯：從半加器、4 位元乘法器到 8 位元 ALU（8 種運算），每個電路都對完整真值表窮舉驗證，並在 tick 級模擬引擎上回放。

這個 repo 只放重現下表所需的程式與結果。程式主要由 AI 工具（Claude Code）撰寫與執行。

## 主要結果與重現方式

| 結果 | 數字 | 重現指令（在 repo 根目錄） | 結果檔 | 報告 |
|---|---|---|---|---|
| 模擬引擎重現 V1 的半加器與全加器 | 半加器 4/4、全加器 8/8 | `python -m biointegrator.tests.smoke_engine_equivalence` | 終端輸出 | — |
| 4 位元乘法器（RCG cube＋MILP） | 256/256 全對、T = 3、942 突觸 | `python -I experiments/rcg/rcg_mult4.py` | `_v2_smoke/rcg_mult4/` | `experiments/rcg/RCG_MULT4_REPORT.md` |
| 4 位元乘法器（＋LP merge） | 256/256、T = 3、739 突觸；比手工版（T = 11、223 突觸）快 3.67 倍、突觸多 3.31 倍 | `python -I experiments/rcg/rcg_lp_merge.py` | `_v2_smoke/` 下對應資料夾 | 同上 §3 |
| 8 位元 ALU，深度 13 | 350 閘、968 突觸、權重 ±1、524,288 列 0 錯 | `python -I experiments/rcg/rcg_alu8_netlist.py` | `_v2_smoke/rcg_alu8_netlist/result.json`（存檔版：`experiments/rcg/results/rcg_alu8_netlist.json`） | `experiments/rcg/RCG_ALU8_NETLIST_FINAL.md` |
| 8 位元 ALU，深度 8 | 434 閘、1,412 突觸（比深度 13 多 45.9%）、權重 ±1、524,288 列 0 錯；引擎抽樣回放 1,034 列，T = 9 全對 | `python -I experiments/rcg/rcg_alu8_netlist_depth8.py` | `_v2_smoke/rcg_alu8_netlist_depth8/result.json`（存檔版：`experiments/rcg/results/rcg_alu8_netlist_depth8.json`） | `experiments/rcg/RCG_ALU8_NETLIST_DEPTH8.md` |
| 瀏覽器檢視器 | 逐 tick 呈現脈衝傳遞 | `python serve.py --port 8765` → `http://127.0.0.1:8765/app/index.html`；或直接開 `web/biointegrator-viewer.html` | `web/models/alu8_depth8.json` | `web/README.md` |

8 種運算：ADD、SUB、AND、OR、XOR、SLT、SLL、SRL。ALU 以 bit-sliced 方式拆成 ADD/SUB、SLL、SRL、SLT 四個運算塊，加上最後的 8 選 1 多工器；AND／OR／XOR 是逐位元閘，直接接到多工器。

## 重現驗證紀錄

2026-12-06 在這個 repo 的乾淨副本裡（Windows 11、Python 3.13、上面的套件版本）依序執行上表指令，全部成功：

| 指令 | 耗時 | 結果 |
|---|---:|---|
| `smoke_engine_equivalence` | 數秒 | 半加器、全加器全對 |
| `rcg_mult4.py` | 2 秒 | 144 個 cube 閘、160 神經元、942 突觸，bit／case 正確率 1.0 |
| `rcg_lp_merge.py` | 38 秒 | 122 神經元、739 突觸，bit／case 正確率 1.0 |
| `rcg_alu8_netlist.py` | 2 秒 | 350 閘、968 突觸、深度 13、0 bad bits |
| `rcg_alu8_netlist_depth8.py` | 12 秒 | 434 閘、1,412 突觸、深度 8、0 bad bits；引擎回放 T = 9、10 皆全對 |

兩個 ALU 的 `result.json` 與 `experiments/rcg/results/` 的存檔版逐欄比對，只有 `runtime_seconds` 不同。乘法器的 T = 3 與手工版 T = 11 引自 `RCG_MULT4_REPORT.md`，腳本的終端輸出沒有印出 T。

## 安裝

```bash
python -m pip install -r requirements.txt
```

不需要外部資料，也不需要 GPU。

## 範圍與限制

- 「524,288 列 0 錯」是對網表做的**邏輯驗證**（8 種運算 × 65,536 組輸入）；tick 級引擎只回放抽樣的 1,034 列。
- T 是演算法的時間步數，不是硬體延遲；沒有任何東西跑在神經形態晶片上。
- RCG 的建構需要完整真值表與組合最佳化（MILP、LP merge），不是局部學習規則。
- `experiments/rcg/` 的報告是研究過程的記錄，部分段落提到原專案裡其他資料夾，這個 repo 沒有收錄那些資料夾。

## 目錄

```
biointegrator/   tick 級 SNN 模擬引擎（core／plasticity／growth／cost／bench／io／viz）
experiments/rcg/ 4 位元乘法器、4／8 位元 ALU 的建構腳本、報告與結果 JSON
web/             瀏覽器檢視器（純 ES module，無 build step）
vendor/          V1 的參照模型（引擎回歸測試的輸入）
```
