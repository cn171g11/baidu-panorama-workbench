# 12.9 县界补充：八个代表城市／县

在七个省级区域的八个指定集合中，**五城新增可用的 WGS84 父界和 71 个县级行政面；沈阳、长春、澄迈仍未覆盖**。这是边界配置，不是街景点位或成功匹配数，也不表示五个省级区域已全域覆盖。此次仅追加五组三件套（15 文件，4,412,691 字节），未重写既有 49 城，也未重复主批 88 城。

## 有效覆盖

每个县面均通过拓扑校验。表中「中心已核 / 无中心」区分真实 OSM `admin_centre` 节点落在父界内的县，与有合格县面但没有该节点的候选县；后一类并未被当作行政隶属已证实。父界成员栏是实际解析的原生边界 way 数 / 父 relation 所列边界 way 数。

| 区域 | 父 relation | 父界成员 | 县面 | 中心已核 / 无中心 | 三件套元数据（原件与输出 SHA-256、查询） |
|---|---|---:|---:|---:|---|
| 广西 · 南宁 450100 | [r2775778](https://www.openstreetmap.org/relation/2775778) | 112 / 112 | 11 | 11 / 0 | [南宁收据](../config/osm-counties/450100.json) |
| 海南 · 海口 460100 | [r2784613](https://www.openstreetmap.org/relation/2784613) | 19 / 19 | 4 | 3 / 1 | [海口收据](../config/osm-counties/460100.json) |
| 重庆 500000 | [r913069](https://www.openstreetmap.org/relation/913069) | 291 / 291 | 37 | 35 / 2 | [重庆收据](../config/osm-counties/500000.json) |
| 陕西 · 西安 610100 | [r3226004](https://www.openstreetmap.org/relation/3226004) | 54 / 54 | 13 | 7 / 6 | [西安收据](../config/osm-counties/610100.json) |
| 宁夏 · 银川 640100 | [r3307138](https://www.openstreetmap.org/relation/3307138) | 27 / 27 | 6 | 6 / 0 | [银川收据](../config/osm-counties/640100.json) |
| **合计** | **5 个父界** | **503 / 503** | **71** | **62 / 9** | |

南宁返回的第 12 个县级关系[隆安县 r2775765](https://www.openstreetmap.org/relation/2775765)含未解析的嵌套 `outer` relation；未输出该县面，不能因此宣称全市 12 县区覆盖。其余候选未发生中心在父界外的排除。重庆、西安父关系缺少 `division_code`，按唯一匹配的中文名及 OSM 层级选择；未补写代码。点位归属依然要同时命中真实父界和县面，缺界、界外、重叠不算精确匹配。

## 为什么没有另取父界也能校验

1. 五城均使用各自 **2026-11-21（UTC）同一份原始 Overpass 响应**。先逐市核对既有抓取收据的城市、端点、时间戳、响应条数、原始字节数与 SHA-256。原查询返回父关系完整的成员 ID 及角色（`out body bb`），并返回县级关系成员未经裁剪的 OSM WGS84 坐标链（`out body geom`）。
2. 只为父关系**自己明确列出的**边界 way，在同一份响应内按完全相同的 OSM way ID 查找坐标链；每个 ID 都命中，重复出现的链逐坐标一致。保留父成员顺序及内、外环角色。没有拼合县面、从县代码推测父界、混用其他日期的 way 或使用 DataV。四个经纬极值均与父关系原 `bounds` 精确相等；包围盒仅作核验，从未作边界。
3. 将父关系和原县响应交给 [`prepareBoundarySnapshot`](../tools/counties/boundaries.mjs#L103-L124)，沿用现有闭环、分支、洞、重叠、合法坐标和行政中心检查，要求 `parentUsable=true` 且县面非空才安装。五组三件套均从原来源再次生成并与安装件逐字节对比。独立校验按 `outer` / `inner` 逐面比对所有原生线段（忽略方向，保留重复次数）：5 个父面 **44,583** 段、71 个县面 **131,738** 段，与各自 OSM 成员完全相同。[父界及关联测试](../tests/county-boundaries.test.mjs)与 [OSM 几何测试](../tests/county-osm.test.mjs)合计 35 项通过；此处未执行正式构建或点位审计。

每市收据保留准确的 Overpass QL、端点、OSM 基准时间、查询文本和文件 SHA、原抓取收据 SHA、原始响应与两份 GeoJSON 的 SHA/字节、成员数量和有序几何摘要。`parentRawSha256` 与 `rawSha256` 相同**恰因它们是同一原件**，不是凭空生成或下载了第二份响应。`orderedMemberGeometrySha256` 是按父关系原成员顺序，把各边界 way 的 `[ref,role,[[lon,lat],…]]` 用 JavaScript `JSON.stringify` 紧凑序列化，每项加 LF 后计算的 SHA-256；该摘要与成员角色、坐标和顺序共同绑定。

## 未覆盖及停止条件

| 区域 | 结论 |
|---|---|
| 辽宁 · 沈阳 210100 | 在可信原始、直接县面和隔离 OSM 缓存中未找到完整原件。经配置系统代理向[项目批准端点](https://overpass-api.de/api/interpreter)串行 POST 了 1 次沈阳具名父界及 `admin_level=6` 县界查询；2026-12-09 17:38:56 UTC 收到 HTTP 502（5.8 秒），即停止所有余下请求。无合格配置。 |
| 吉林 · 长春 220100 | 同批缓存未发现可验证的原生父县界。因上述停止条件，**没有**发起长春请求；不据此判断 OSM 是否有数据。 |
| 海南 · 澄迈 469023 | 同批缓存未发现可验证的该县原生关系；海口父界不能代替澄迈。**没有**发起澄迈请求，不生成占位快照。 |

本轮共发出 **1 / 14** 次允许的公开 OSM 请求，未重试、未换端点、未直连；未查询街景或小蓝点。五个成功快照全部由已有缓存离线产生。

边界数据：**© OpenStreetMap contributors**，采用 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)，见 [OpenStreetMap 版权与署名](https://www.openstreetmap.org/copyright)。这些是指定快照的可核验几何，并非现行官方行政区划认证。
