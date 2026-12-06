# RCG archived prototypes

這些檔案不屬於目前結果，保留是為了避免重寫同一個錯誤。

## `rcg_alu8_decomposed.py`

早期的 8-bit decomposed 原型。它有兩個問題：

1. 把 A/B 各 8 bits 打包成 8-bit subnet（4+4），不是 16-input；
2. truth-table lookup 的 index 與 packing 不一致。

因此它的 8-bit 結果不可用。正確的 8-bit 結果在：

- `../rcg_alu8_netlist.py`
- `../RCG_ALU8_NETLIST_FINAL.md`

8-bit 精確 per-op 的規模問題見：

- `../RCG_ALU8_SCALE_PILOT.md`
