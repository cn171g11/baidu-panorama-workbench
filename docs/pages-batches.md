# GitHub Pages 分批直接托管城市

## 当前托管方式（2026-12-29）

[归档目录](<../data/catalog.json>)记录全部主键。自 2026-12-29 起，Pages 仅部署报告页、报告所需的分类/时间/蓝点城市摘要、根报告入口和旧路径跳转；**不托管街景或蓝点点位分片**。当前旧地图路由跳转到 <https://cnexploring.cn/streetview?mode=baidu>。报告计数依[发布配置](<../config/pages-publication.json>)选择国内集合，但不等于线上点位托管数量；仓库存档点位仍按同ID成功 `sdata` 四字段规则分类。

根 `data/` 保留完整百度元数据，报告构建从主记录导出无分片摘要，不改写归档分类。`.github/workflows/pages.yml` 使用 `tools/build_report_pages.mjs` 构建报告，不再运行 `npm run build:pages` / `tools/publish_pages.mjs`，也不会托管点位分片。

[发布配置](<../config/pages-publication.json>) 控制实际发布城市。**历史批次（非当前快照）：** 澳门归属修正后保留24,796条；阿拉善盟、滨州、澳门112,521条已有线上验收。2026-11-19按用户无人值守请求加入香港与拉萨并用本地panoid补齐：香港403,873条、拉萨133,284条，累计5集合 / **649,678条**；全国293集合 / 19,356,607唯一ID。7个已属深圳的重复ID保留原归属。香港父界严格校验失败，完整点位暂以未匹配分片发布；拉萨采用8县区真实OSM边界。详情见 [香港拉萨导入](<hk-lhasa-import-20261119.md>) 和 [澳门修正](<macau-import-20261117.md>)。构建清单未经实际线上验收不得称为已上线。

Pages 每次部署整体替换旧快照。CI 先运行全量测试与归档校验，再对生成的报告站点运行 Chromium 验收；只有报告渲染、归档与蓝点汇总、版本公告、按钮键盘/指针操作、窄屏布局及重定向通过才上传 Pages 制品。CI 不访问外站来判定其可用性，而是让浏览器发起导航并拦截核对目标 URL。JSON 和截图单独保存为 `report-browser-evidence`，不属于公开站点。

本地复现（输出目录须未使用；必要时加 `--browser` 指定 Chrome/Edge 路径）：

```powershell
node tools/build_report_pages.mjs --output dist/report-pages-local
node tools/browser_report_check.mjs --site-root dist/report-pages-local --result-dir dist/report-browser-local
node tools/browser_report_check.mjs --url https://cn171g11.github.io/baidu-panorama-workbench/ --result-dir dist/report-browser-live
```

本地预览验证 `404.html` 本身的跳转；线上模式还实测 GitHub Pages 对未知路径返回的自定义 404 页面。

## 历史：增加点位托管城市

以下过程仅解释 2026-12-29 之前的 full-viewer Pages 发布。**不要对当前 report-only 网站运行这些命令**；它们会构建完整地图和 point shards。若用户将来明确要求恢复某些点位托管，应先重新确认范围，再更新发布政策和专门 CI。

1. 历史上只在 `cities` 数组追加六位城市 ID，不移除已成功发布的 ID。也可以使用工具先查看计划，再追加较小城市：

```powershell
node tools/expand_pages.mjs 20 --dry-run
node tools/expand_pages.mjs 20
```

`--dry-run` 不写配置；正式命令保留已有城市并按点数从小到大增加最多20城。它不会自动部署或改动根数据。每一批实际部署成功后才能继续执行下一批。

2. 本地运行：

```powershell
$env:GITHUB_SHA = git rev-parse HEAD
npm run build:pages
node tools/browser_data_check.mjs --site-root dist/pages --require-pages --result-dir dist/check-new-batch
```

蓝点未变且本机有受信任的上次完整市级快照时，可单独指定 `--blue-city-cache`；要求缓存为 `dist` 内非链接的独立目录，构建仍核对每个来源的字节、每片 gzip 和解压 SHA。指纹不符时必须正常重建。示例（输出使用新目录）：

```powershell
npm run build:pages -- --output dist/pages-candidate-118 --blue-city-cache dist/blue-cache-118/blue-dots-cities
node tools/verify_domestic_snapshot.mjs dist/pages-candidate-118 $env:GITHUB_SHA dist/intake-pages-118.json
node tools/browser_province_counties.mjs --site-root dist/pages-candidate-118 --result-dir dist/province-counties-118
```

3. 检查构建输出 `total`、`collections`、`compressedDataBytes` 和实际大小；默认上限900MB。
4. 只提交发布配置/构建代码/必要页面改动。不要提交 `dist`、APK、签名材料、本地AI记录或原始下载包。
5. 历史 full-viewer 部署成功后需核对 `build.json`、`publication.json` 和真实城市 `.json.gz`。当前 report-only 发布不包含这些街景资产；只应校验报告 summary、重定向和 artifact 白名单：

```powershell
node tools/verify_pages.mjs --commit <完整Git提交SHA> --output dist/verified-batch.json
```

[分片核验工具](<../tools/verify_pages.mjs>)支持普通分片与县级分片，核对压缩和解压后的 SHA、大小与计数。本地完整快照还须通过[各省级区域的浏览器验收](<../tools/browser_province_counties.mjs>)：按目录选县，检查隐藏筛选、地图像素、列表中的 ID 和实际请求；没有县级覆盖与没有发布街景分开记录，不当作显示成功。
6. 成功后再扩下一批。失败时保留完整源数据；恢复上次成功发布的城市清单并重新部署。Pages每次部署是整体快照，不能靠省略旧文件累积文件，必须把已成功城市继续包含在清单中。

## 尝试全量

独立试验配置可用 `cities: ["all"]` 表示所有**可发布的国内集合**，不包含仅存档的海外数据。正式的 `domesticSupplementOnly` 策略要求显式国内白名单。历史全量部署曾因服务端同步超时而失败；不要通过删除原始记录来缩小产物。

## 发布安全和计数

- manifest为 `codec: "gzip"`、`source: "github-pages"`，URL只允许本站相对路径 `baidu/<id>/points-NNN.json.gz`。
- 分片gzip压缩前核对全库验证SHA，写后回读并解压逐字节比对。
- 浏览器核对gzip前后的大小与SHA，并验证百度来源、重复ID和条数。
- 当前report-only模式下，`config/pages-publication.json` 的 `cities` 只选择报告汇总范围，不代表在线托管了这些城市的街景或蓝点点位；`data/catalog.json` 的 `catalog.total` 仍表示完整归档主键数。历史full-viewer构建报告中的 `hostedPanoids` / `sourcePanoids` 不代表当前Pages点位发布。未展示不等于从归档删除。
- GitHub Pages本身仍不保证中国大陆所有网络可达；此方案减少对独立GitHub Raw域名的依赖，不是国内CDN保证。
