# 12.8 街景资料：原件、归属与逐城结算

本次是在 v1.17 已导入状态上修复来源链，不是再导入一次。[逐城收据](../data/imports/intake-1208.json) 中 `added` 是相对两批导入前的归档增量，`merged` 只增加来源关联，不增加城市点数。两份输入之间没有重合，输入各自内部也没有重复 ID。

| 输入 | 原件记录 | 有归档主键（含合并） | 新增主键 | 合并到旧主键 | 城市待定、未计入归档 |
|---|---:|---:|---:|---:|---:|
| ZIP，9 个 JSON 成员 | 55,812 | 55,800 | 55,728 | 72 | 12 |
| TXT，仅 panoid | 12,583 | 12,583 | 11,777 | 806 | 0 |
| **合计** | **68,395** | **68,383** | **67,505** | **878** | **12** |

归档从 21,486,730 增至 **21,554,235**；本次修复相对已经包含这 67,505 个新 ID 的工作树净增 **0**。不把 878 条来源重合或 12 条待定算成新增，也不把本地归档数量说成网站已发布数量。

## 来源与分类是两件事

- ZIP 容器 SHA-256：`8b0a2bd2f775ec67fe86a673ad4abba9715ac7705a5cce0a35e8b2715bdcd67f`。每个成员原始字节的 SHA、大小、总条数、实际归档和挂起条数见[来源账本](../data/imports/source-summary.json)。ZIP 归档主记录及 72 条合并观察的 `extra.originalRecord` 都是该成员对应元素的完整解析值；`extra.sourceRecordIndex` 为从 1 开始的原件行序。`sourceId` 指向真正的成员 SHA。ZIP 合并观察的 `rawSha256` 沿用导入器约定：对象键递归排序后的紧凑 JSON 摘要；TXT 合并观察的同名字段则直接取原始 ID 行字节（不含换行符）。文件级 SHA 均直接取原始文件字节。未对压缩包作任何修改。
- ZIP 原件的 `isHidden=true` 是历史来源声明，不是入库分类。预处理曾改动 `isHidden`、`sourceType`、`verification` 后再把副本当原件保存；修复把这三个字段恢复，其他原件字段必须逐个相等。规范行的分类保留独立四字段规则；`extra.sdataResponseSha256` 标识同一目标自己的成功响应。推定隐藏要求 Roads/Links 均为空数组、HasTopo 为 0、TimeLine 长度恰好为 1；时光机要求 Roads/Links 均非空、HasTopo 为 1、TimeLine 长度大于 1。其他本批结果标为 unknown，不冒称常规；不使用 Provider 取值作为门槛。
- TXT SHA-256：`009b25bff31558c25d46d552f52edb2126a2f0726cd1a1fd481aa855405c53fa`。TXT 只有 ID，没有位置、日期或方向。新增行的 `extra.originalRecord` 是原文本 ID，`extra.sourceLine` 为从 1 开始的实际行号。目标响应的原始 X/Y（BD09MC 厘米）和 Provider 代码作为来源观察单独保存。规范行 `row[9].x/y` 为米，`row[1]`、`row[2]` 为 BD-09 经纬度。既有点只加 TXT 来源观察，不覆盖之前的位置、元数据或分类。[合并收据](../data/imports/existing-ids.json) 给出两个来源的真实主键数及排序 ID 指纹。
- [账本](../data/imports/source-summary.json) 的 `sha256/bytes/inputRecords` 指原件；`rawRecords` 是进入该归档账本的原始记录数（含重复来源）；`pendingRecords` 是另存但不纳入该账本的数。`processedSubset` 仅说明历史处理工件的 SHA、字节数和实际处理量，不代表输入文件。对于 TXT，旧 11,777 行的 sdata 派生文件不是原清单，也不是 ZIP。

| 四字段判定 | ZIP 原件 | ZIP 新增 | ZIP 既有 | ZIP 未归档 | TXT 原件 | TXT 新增 | TXT 既有 |
|---|---:|---:|---:|---:|---:|---:|---:|
| hidden | 21,089 | 21,018 | 59 | 12 | 12,583 | 11,777 | 806 |
| time-machine | 1,093 | 1,093 | 0 | 0 | 0 | 0 | 0 |
| unknown | 33,630 | 33,617 | 13 | 0 | 0 | 0 | 0 |

## 城市归属与待定

旧空间映射从归档 JSON 的任意 27 位字符串取 owner，连 links、历史引用都可能命中。ZIP 的 136 个 `existing-owner` 中只有 **72 个**是既有主键（均滨州；原主记录不迁移）。另外 64 个新主键逐个使用原件 BD-09 坐标和 2026-11-26 DataV 市界快照做严格面内判定；经纬度转 GCJ-02 使用该快照的工作解释，不是官方区划认证。包含内环的多边形不把洞内点当命中。61 个保持原城市但纠正依据，**3 个改城**：常州→无锡 2 个，淄博→滨州 1 个；三条均为 unknown，城市隐藏 ID 不因这项修正改变。不使用 panoid 前缀、距中心或最近岸线补猜。

[待定原件档](../data/imports/intake-1208-pending.json) 保存 **12 个 ZIP 海岸点**的成员 SHA/行序、完整原件、原坐标、派生坐标、四字段和响应 SHA。已有 OSM 面内结果未命中；核对上述本地 DataV 快照仍为零命中。`city:null` 是有意保留，**未入任何城市、全国归档或发布统计**，尤其不归入新疆暂存集合。边界快照不是现行行政认定，未来有可复核的新证据时可按同一 ID 重新判断。

旧审计队列的 `city` 是抓取当时的占位，不等于档案 owner：40,545 个初次 OSM 未命中的 ZIP ID 曾落在 `659900`，其中 40,533 个后来由 DataV 面内命中，12 个仍待定；11,777 个 TXT 新点曾标成 `unassigned-20261208`。这不表示这些点真在新疆或不属于任何城市。按城市重算收据必须以当前归档主键为准，不能直接按旧队列 `city` 分组。

TXT 三城的新增分别是合肥 7,118、芜湖 3,209、马鞍山 1,450；806 条合肥既有 ID 单列合并。ZIP 和 TXT 的全部逐城增量、各城原/新总数，以及分组分类数均见[逐城收据](../data/imports/intake-1208.json)。`previousArchive`、`archive` 是城市全归档数，不是该次原件条数。

## 离线复核

[修复工具](../tools/repair_1208_intake.mjs) 针对本次已导入、未修复的具体目录 SHA 固定运行，依赖当前私有快照、主键索引、空间报告与只读 sdata 响应缓存；不联网、不重扫全国、不复制全库。先核对两个输入的真实字节，验证 ZIP 归档主键与曾精确处理的 72 个观察一致、用 ZIP 后/TXT 前的签名索引核对 TXT 的 806 个主键，再单独重验 64 个误用 owner 的点和 12 个待定点。原件以 SQLite 按 ID 索引；归档仅顺序读取与本批有关的分片，既有无关行的 JSON 字符串保持原样，输出逐行流式数组并设 90 MiB 上限。

```powershell
node --max-old-space-size=128 tools/repair_1208_intake.mjs stage <original.zip> <original.txt>
node --max-old-space-size=128 tools/repair_1208_intake.mjs verify <run-directory>
# 仅在确认独占正式写入窗口、验过暂存及其原始指纹后：
node --max-old-space-size=128 tools/repair_1208_intake.mjs apply <run-directory>
node --max-old-space-size=128 tools/repair_1208_intake.mjs verify <run-directory>
```

此次按原始响应 SHA 去重，核对了 **2,490** 份缓存响应中的目标 ID 和四字段。只重写 120 个涉及城市的 121 片，其中 120 片先前被压成单行；最大写回分片 **75,244,936 字节**，小于 90 MiB。入库主点的显示分类相对修复前改变 **0** 条。发布收据只应计新增隐藏 32,795、新增时光机 1,093、新增 unknown 33,617；这不是全站或 Pages 总数。

`verify` 对输入逐 ID 再读实际输出，重算输出 SHA、行数、边界、分类、原件、来源行号、坐标和观察。`apply` 只替换逐个复查过前/后 SHA 的目标文件，备份限于被替换文件，保留在私有运行目录；修复后的正式目录不能重新 `stage` 同一批。全国校验、Pages 构建及部署是独立步骤，不由这份收据代替。
