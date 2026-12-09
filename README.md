# 展签来源复核台

离线检查采用合成资料的展位、样品、准用范围与展签。在展会上可用于归档演示。样例不表示真实产品、许可或认证。

```sh
npm ci
npm run build
npm test
npm run acceptance
npm start -- encode --scope samples/scope.json --entries samples/entries.json --output /tmp/exhibit.seq
npm start -- review --scope samples/scope.json --file /tmp/exhibit.seq --request samples/request.json
```

源文件采用 UTF-8 JSON 文本序列。每条以 ASCII RS（0x1e）开头，紧接 JSON 对象，外部以 LF 结束。允许对象内部换行。原文范围是从零起算的半开区间。外层对象严格解析，重复键、无效文字、序列中断保留源位置，单条最大 64 KiB。

批次由 open、样品或撤样记录、seal 或 abandon 组成。封口计数须与实际记录一致；未封口的材料不能加入台账。新批次日期按已确认收件顺序递增或相等，来源版次递增。重传的内容需与已接收批次相同。样品记录注明来源、展位、产区、批号、重量及约定的多语称谓。只有合法来件才能生成展卡，撤样不擦除历史依据。

可用 `compare --widths 1,83,4096` 复算不同读取边界。`inspect --salvage yes` 排查坏尾，不能用于正式签样。`seal` 将完整展签保存到新路径，`verify` 可核对原输入和原许可。查样品用 `lot`，按源字节反查用 `locate`。收件清单通过 `receiving` 核对，均匹配时使用 `close-receiving` 留档。盘点用 `reconcile`，按日期对照及现场查询可使用 `changes`、`tour` 等，运行 `npm start -- --help` 查看命令。

## 续展与检测依据

值班员为同一样品续办下一场展期时，检测报告可以分批送达：`report` 声明按 `part`/`parts` 记载片段，同一报告跨批次接齐后才算完整收件。报告同时保留三个时间口径：`sampled` 是检测实际发生时间，`from`/`until` 是依据对下一场的有效期，`received` 是本台收齐全部片段的批次日期，不能只凭报告上的检测日期倒推早先出签时已有该证据。

- `renew --request` 逐批号给出续展结论：`ready` 表示已有在办理日前收齐、且覆盖下一场的依据；缺报告、片段未齐、依据对下一场失效、办理后才收齐分别记为 `report_missing`、`report_partial`、`report_expired`、`report_late`，连同未登记、已撤样、准用失效和语种缺失一并列入挂起。
- `seal-renewal` 只把当前 `ready` 的批号冻结为正式凭证，`verify-renewal` 用原声明复算。凭证办结后才收齐的报告不能更换已发出的凭证，但会进入台账供下一次办理。
- `renewal-trace --sessions` 对照两场或多场办理，分别列出每场采用的依据，并同时呈现检测发生时间与本台接受时间；`lot` 可查看某批号的全部报告及各片段出处，配合 `locate` 回查原始字节。

