# 县级行政区分片查看

## 发布模式

Pages 配置中的 `countySelection` 控制街景县级分片范围：`supplementary`（默认）只发布国内补充口径允许的街景行；`all` 发布选定城市的全部街景分类，包括常规、隐藏、时光机和未知。两种模式都使用同一 OSM 县界与未匹配分区，分类统计必须在县、市两级闭合。启用 `countyUnknownNearest` 时，未被唯一县面覆盖的**未知**分类行按最近的县级边界线段归属，`administrativeArea.match` 记为 `nearest`，并保留 `nearestBoundary.distanceMeters` 与候选并列数；这是按查询纬度计算的近似米制距离，不是测地线或权属认证。其他分类和已匹配/歧义结果不变。小蓝点继续使用独立的 `data/blue-dots-osm/` 清单和资产，不进入街景县级分片。

## 查看方式

在查看器选择 **省份 → 城市 → 县／区**。选择城市会载入该市的已发布数据；选择县后，街景限于该县分片、蓝点限于有证据属于该县的记录。两套目录指向同一县时只显示一个入口。「隐藏」只画街景，列表和地图使用同一筛选结果。如果当前城市只有市级分片，不能把全市街景当作某县的街景；界面会说明该县缺少已发布的归属。

县级街景每片最多 **25,000** 点。多片可切换或选择全部，较大的集合会提示内存风险。报告中的省、市、县和分类汇总只读目录，不下载点位正文或边界几何；县链接可直接定位。

## 空间归属及可信边界

- 行政边界来源是 **OpenStreetMap（OSM）**，不是官方行政区划认证。大陆县级通常使用 OSM `admin_level=6`；直管县级市／林区可使用该行政实体自身。
- 原归档仍为用户确认的 **BD-09**。构建将每个点转换为 **WGS84** 后，用原始 OSM Polygon / MultiPolygon 进行精确点在面内判断，支持洞、岛屿、多组件；不把包围盒当边界、不简化原始几何。
- 按 OSM 中文名／`name:zh` 与层级选定真实父市关系，并使用父市真实多边形围栏。OSM 区域查询可能返回邻市县；真实 OSM `admin_centre` 在父市之外的候选会排除，缺少行政中心的候选明确记录，点仍必须在父市围栏内。
- 县名、行政代码和 panoid 均不能代替几何匹配。OSM `division_code` 可能缺失、重复或过时：缺失／冲突时以 `osm-r<relation-id>` 作为独立分片键，保留原 OSM 代码及关系编号，不伪造现行县代码。
- 共享边界或多县重叠命中多个县时归为 **歧义**；无命中、坐标漂移、市界外、县界缺失或父市几何不可用均归为 **未匹配**。这些点完整保留在独立 `unmatched` 分片，没有被丢弃。
- 精确判断仅相对于本次 OSM 快照和坐标转换结果。源点位的真实采集位置、OSM 边界质量和现行行政归属不是本站逐条认证。

已发现上海宝山区 OSM 关系 `398374` 的外环存在分支歧义，本轮不猜测拼接；受影响点保留在未匹配分片。儋州市没有返回县级区划，点也完整保留在“县界未覆盖”分片。其他源边界问题、邻市候选排除和重复代码均写入每市边界元数据。

## 数据保留和发布契约

根 `data/` 和原始输入在**构建阶段**只读，派生发布不重写归档。历史五城发布（`152900` / `371600` / `540100` / `810000` / `820000`）曾托管 649,678 条；当前发布范围应查[发布配置](<../config/pages-publication.json>)与该次站点目录。两城导入的历史细节见[香港与拉萨](<hk-lhasa-import-20261119.md>)。

香港完整父界 r913110（CN-HK，`admin_level=3`）有两个孔洞相触，`parentUsable` 仍为 `false`。历史发布因此把所有香港点保留在未匹配分片。当前只对[经固定指纹核验的原生组件 #11](<hk-county-component.md>)及严格唯一命中的区面作局部空间归属；其余组件、触边或歧义仍不分配，不能理解为香港全域已覆盖。拉萨父界 r2745046 与 8 个县区走常规父界验证；[澳门与珠海的历史归属修正](<macau-import-20261117.md>)不受此机制影响。

县级派生路径：

```text
baidu/<city-id>/counties/<county-id>/points-001.json.gz
```

派生行仍保留原九字段及全部额外元数据，继续补全带来源的 panoid 时间，并加入：

```json
{
  "administrativeArea": {
    "source": "OpenStreetMap",
    "level": "county",
    "cityId": "371600",
    "countyId": "371602",
    "countyName": "滨城区",
    "osmRelationId": "5678249",
    "match": "matched",
    "boundaryDate": "OSM快照时间"
  }
}
```

`unmatched` 分片中 `countyId/countyName/osmRelationId` 为 null，`match` 为 `unmatched` 或 `ambiguous`。

每市 `counties` 计数、分类和日期摘要合计须精确等于城市摘要；县不是新增点集，不能再累加到全国／省市总数。发布清单 `sources` 和城市 `sourceFiles` 保留原归档 SHA/字节数；县资产 `sha256/bytes` 对应派生 JSON，`compressedSha256/compressedBytes` 对应实际 gzip，并流式解压回验。

## 低内存策略

- 下载边界走已有系统代理，串行低频、缓存响应；无配置代理时停止，不静默直连。证书验证开启，不修改用户代理设置、不保存代理地址或凭据。
- 每次只加载一个城市的边界；源点逐条读取，64 KiB 读写缓冲，县级输出先暂存、逐片 gzip，不创建整市或全国点数组。
- 国家源唯一性校验继续使用 SQLite 磁盘索引，16 MiB 页缓存、关闭 mmap。
- 测试和构建使用 Node `--max-old-space-size=128`，测试并发 1；边界下载、全国验证、构建和浏览器重任务不并行运行。
- 浏览器只缓存一个当前集合；切换县／片会取消旧请求，已取消结果不能回填缓存。默认每片最多25k；“全部”选项不是内存无上限的保证。
- **128 MiB 只限制 JS 堆，不是进程 RSS 或整机内存上限**。以实际构建测量记录为准。

## 构建与覆盖实测

以下为 2026-11-14 的31城发布基线测量（此后清单已按用户要求缩减为滨州单城，测量值未重跑）：当时31城目录包含 **275 个OSM县／区边界**（30城有县级几何，儋州无县级几何；237个县区实际有点位）；共生成250个点位分片。总数 **1,084,663**：单一匹配 **1,056,333**、未匹配 **28,330**、歧义 **0**，合计不变。275包含源城下有界但零点位的县区，不等于275县均有百度点位。

2026-11-14本地最终安全修复版本串行构建 **93,016ms**，峰值 RSS **234,627,072字节（约223.8MiB）**，JS堆限制128MiB。此前首次测量93,670ms/约225.6MiB。这是单Node构建进程，不是浏览器或整机内存；实际值受环境和边界大小影响。不会将128MiB称为总内存上限。

## 更新与验证命令

```powershell
# Windows：通过现有系统代理取得公开OSM关系，顺序执行
python tools/fetch_osm_counties.py
python tools/fetch_osm_parents.py
node --max-old-space-size=128 tools/prepare_osm_counties.mjs

# CI构建只用已校验提交的边界快照，不依赖运行时Overpass可用性
npm test
$env:GITHUB_SHA = git rev-parse HEAD
node --max-old-space-size=128 tools/measure_county_build.mjs --output dist/pages-county-release
node --max-old-space-size=128 tools/browser_county_check.mjs --site-root dist/pages-county-release --city 371600 --result-dir dist/county-browser-check
```

真实浏览器检查记录：首页／选市无点位请求、单县单片同源 gzip、换片、换县、快速切换取消、日期筛选、详情与导出往返、县级报告和深链接，以及 390／1440 宽度布局。为减少网络和内存，县级功能验收屏蔽底图瓦片；地图底图可用性不是该项验证的结论。

## OSM 许可

边界数据：**© OpenStreetMap contributors**，采用 [Open Database License（ODbL 1.0）](<https://opendatacommons.org/licenses/odbl/1-0/>)；[版权及归属说明](<https://www.openstreetmap.org/copyright>)。本项目提交原精度 WGS84 边界快照和来源 SHA，报告提供 OSM 关系链接和许可归属。OSM 许可不改变用户提供百度点位元数据的原始来源，不意味着授权复制百度影像。
