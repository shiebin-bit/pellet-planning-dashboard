# Millplan 操作说明

**v0.5.43 · 2027 年 1 月 1 日**　[英文速查表](Millplan_Quick_Start_EN.pdf) · [英文完整手册](USER_MANUAL.md)

## 当班操作速查

首次进入 **Overview** 可点 **Start tour** 认识 7 个常用入口，或点 **Skip** 跳过。之后可从侧栏 **User manual → Guided tour** 重开引导。

在 **User manual** 点 **中文**，按任务或按钮名搜索。用上一步、下一步、方向键或左右滑动翻页，点截图可放大。当前窗口内重新打开手册会回到上次的步骤。Viewer 只显示查看与导出相关的任务。

Admin 在 Orders 点 DO → Edit order，核对客户、目的地、日期及备注。SAP 袋装单可在 Actual Quantity 填写实际需要的正整数袋数，原 SAP 数量保留。手动单和 WhatsApp 单直接修改 Quantity。保存后重新生成排程草稿。新 SAP 散装单等待 Sales 经 WhatsApp 确认。上限 25 MT、实际需求 18.6 MT，按 18.6 MT 扣除预留和已有排程。填正数，最多三位小数。超限只送审核。先核对预留和关联卡片，改量前先解除未开始分配。已执行或取货的单据锁定。写明原因并确认后查看 Order edit history。此处数量不代表生产量或取货量。

用个人账号登录并确认 PostgreSQL 工作区、日期和 PM。Admin 可维护账号、录入和恢复资料。Viewer 可查看生产、库存、订单和交班记录，能导出 Excel／PDF，不能更改业务资料、生成排程或下载数据库备份。

1. **核库存。** 在 Import Excel → Baseline import 核对日期表上半部的 Opening、每日变动和 Closing。已有台账时先查清差额，再填写原因确认调整。下方订单、Remark 和药料字段均忽略。
2. **收订单。** SAP orders 支持直接导出的 Bag 与 Bulk 文件（含 Sheet1）和含两张订单表的工作簿。按马来西亚日期只接收明天起的 Goods Issue Date。核对两类订单数量和排除原因。物料栏出现日期、布尔值、Excel 错误、负数或丢位时，回 SAP 核实完整编码后重新导出。不能用 5220 等简称推算编码。
3. **复核差异。** 同 DO、同完整物料的旧单原为周五 100 袋，新文件变成周六 120 袋。SAP follow-up 更新的是最近观察情况，系统仍按周五 100 袋处理。经业务确认后，在 Import review queue 比较 Current 与 Imported candidate，选可修改的栏位并说明原因。Bag 和 Bulk 分开比较，只比较对应日期范围内的有效订单。缺失不等于取消。
4. **查库存和需求。** 导入时默认勾选 Use existing stock to fulfil new orders。取消后该批新订单须单独生产，不用一般库存抵扣，旧单选择不变。Stock → Forecast 可查 7、14、30 天，按包装、Medication 和 FMR／OMED 核对首次短缺。预测按 Issue Date 估算取货，不写入台账。现货 30、订单 100 时，MTO 还需 70。若标准 MTS 另需安全库存 20，共需 90（无其他预留、排程和超产时）。
5. **批量修改。** Orders → Quick edit 只编辑当前页。Ctrl+Z 撤销，Ctrl+Y 重做。Save changes 前核对变动。Keep draft & close 在本机保留，同一账号回来用 Restore draft。Cancel 后确认放弃会清除草稿。保存失败先查最新记录，按 Check latest values 逐项比较 Keep mine 与 Use latest，锁定栏位选后者。
6. **排产。** Generate planning 分开选择排产日期和 Goods Issue Date，可选不连续日期、排除个别订单。检查 PM1–PM4、停机、未排数量和是否需要补库存。订单优先时，空闲 PM 仍可同步补货。调整后先 Review planning 再确认。旧草稿过期时重新生成，先核对有无已保存的卡片。
7. **记录和取货。** 生产先分配给原订单，余量才进入可用库存。Record quantity 填本次数量，Mark as done 填最终累计量。已记 40 袋、最终 70 袋，填 70，系统只补 30。散装用 MT。按实际取货量分次记录，合并取货逐单核对客户、目的地和分摊。超时先查流水，避免重复入账。全部取完才是 OUT。
8. **报表和交班。** 用 History 核对日期、产线和实际产量。Export → Date range report 导出。Shift handover 由上一班 Admin 选日期、核实未完工及未解决事项，按 Hand over 并确认。下一班用自己的账号 Review & acknowledge → Acknowledge。签收后仍须跟进，事项解决才选 Mark handled。跨夜时排程按计划日统计，实际入库按入账日统计。

**版本与恢复。** Settings → Desktop 核对安装版本与 Check for updates。Planning board → More → Planning versions 每个计划日最多保留 30 个版本。恢复前检查影响范围。整库替换另用 Settings → Backup & recovery，先下载当前备份。JSON 恢复不替换账号密码，也不包含本地草稿。

[查看本版排产界面](assets/board-0540.png) · [查看 Quick edit 修改示例](assets/quick-edit-0540.png)

## 启动和资料保存

运行 Millplan Setup 安装包后，从桌面或开始菜单打开 Millplan。程序会自动启动本机 PostgreSQL 和排程界面，不需要另外安装 Node.js 或数据库。请从桌面应用进入，连接端口以当次启动为准。新电脑默认空白，先导入库存，再导入 SAP 订单。

关闭窗口会保留在系统托盘；选择 Quit 才会关闭程序和数据库。数据和备份保存在 `%LOCALAPPDATA%\FFM\MillPlan`，正常更新及卸载不会删除。公司电脑使用安装包，不要复制包含私人资料及凭据的数据目录。离线 HTML 仍是独立的浏览器记录，不和 PostgreSQL 共用。

## 界面布局

界面使用白底、深蓝操作色和少量 FFM 金色导航标记。绿色完成、灰色未开始、蓝色运行、黄色暂停、红色异常的规则保持不变。Planning board 常用的 Generate planning 保持可见；Plan from Orders、Copy planning、Combine cards 和 Undo 在 More 内。按 Escape、点击其他区域或移出键盘焦点可收起 More；关闭弹窗后焦点回到可见的 More 按钮。


Overview 和 Planning board 的顶部工具栏显示排产日期、Today、Export 和 Add production。History 提供 Export 及可直接打开的 Date range report；Orders、Stock 和 Settings 不再显示排产日期或新增生产入口。左侧保留 Overview、Planning board、Orders、Stock、History 和 Settings；平板会缩成图标，手机从左上角菜单展开。

Overview 先显示四项总数和当日时间轴，点产品段可查看卡片；指标旁的资讯按钮可查看完整计算说明，支持键盘 Enter、Escape；四项总数是 Daily planned quantity、Within-shift plan、Received into stock 和 Planned utilisation。Daily planned quantity 是分配给该排程日期的整张卡片总量；Within-shift plan 按生产时段估算落在当前班次内的份额，包含前日延续的生产。Received into stock 按入账日期计算分次生产入库及更正／冲销，包括尚未 Done 的卡片；不代表精确的班次实际产量。旧袋装记录若缺少当时袋重，会列出未计入的笔数。时间轴之后先看 Needs attention 和 Plan vs actual；Line capacity details 与 Next production tasks 可按需展开，停机记录继续保留。Planning board 四条产线横向排列，电脑 1366 × 768 可完整查看；新增、复制、报表和卡片详情在当前页面弹出。

## 日常 planning

Overview 的 **Orders & stock priorities** 提供四个入口：逾期仍需排产的订单、指定日期范围内待取货订单、低于安全库存的标准 MTS 产品，以及待审核 Excel 差异。数字包含全部匹配记录，点击会清除旧搜索、筛选和页码，直接打开对应清单。它按现实 MYT 日期计算，与顶部选择的 planning day 分开；即将到期范围明确显示为今天至三天后。刷新中或加载失败时暂时不能跳转，按 Refresh／Retry 重试。

展开 **Source dates** 可分别查看最新 Excel 资料日期、最近上传时间及该文件的日期、库存基准和最近核对库存日期。补传旧文件不会把旧资料日期当成最新日期，也不代表 SAP 已同步所有订单。低库存入口只显示安全库存对应的标准版本，不混入 Medication／FMR 其他库存。

自动排程草稿的数量、日期和产线修改会按该线实际工作时段重新校验；例如某天延长至 21:00，符合加班时段的卡片可以直接确认保存。Overview 时间轴也会标示各线不可用时段。

Planning board 在电脑和手机都可切换 **Timeline／List**。电脑默认横向时间轴，手机默认 PM1–PM4 列表；列表显示完整描述、包装、状态、数量、时间和订单数。点一行打开详情，再用 Move 调整产线或位置；Timeline 支持直接拖动。电脑和手机的选择分别在本次使用期间保留，互不改变。两种视图都沿用 Day／Full plan 范围，并显示停机时间；跨日卡片会显示日期。

Overview 的 **Daily／Week capacity** 可切换当日时间轴和周一至周日的产能预览。每格显示该线当天的负荷百分比、已占用／可用工时、班次内计划 MT 和延续／待填数量提示。负荷包含生产及换料时间，停机从可用工时扣除；各线加班、关闭和跨午夜班次分别计算。跨日卡片只计算当天生产时段对应的数量，避免每天重复计算整批。左右箭头查看前后周，点击一格进入该日 Planning board。查看周产能不会新增或移动卡片，也不代表实际 OEE。

1. 在日期选择器直接选日期、月份和年份。
2. 在 Planning board 按 Add production，或产线旁的 +，填写产线、产品、订单、bin 和数量。保存后等待数据库确认。
3. 未开始的卡片可以直接拉到另一条产线。放在另一张卡片上会插入它前面，放在空白处则排在后面。放下后先查看 Review production move：显示移动前后时间、受影响卡片、产线使用率及订单交期风险；按 Confirm move 才保存，Cancel move 保留原排程。详情内的 Apply move 也先打开这个预览。若资料已更新，关闭预览、刷新后再移动。移动后确认新的 bin。Undo 只能撤销最近一次移动，其他修改会使它失效。
4. 点卡片看完整资料。底部固定操作栏的 Start production 自动记录当前实际开始时间；详情上下滚动时按钮仍在画面内。运行后按 Record quantity 跳到分次产量输入框，填写后再按 Record production quantity 入账。Mark as done 打开最终累计产量表单，底部 Confirm done 完成生产。
5. 完成时按 Mark as done，核对单位并填最终累计产量和备注，再按 Confirm done。结束时间由服务器自动记录。

灰色＝未开始；蓝色＝生产中；黄色＝暂停；绿色＝已完成；红色＝有问题。黄色斜线是 changeover。已开始/完成的排程会锁定，避免移动后改掉实际记录。

## 暂停、恢复和停机时间

开始生产后，卡片详情的 **Stops & runtime** 可按 **Pause production**，填写原因后按 **Confirm pause**。暂停时间由服务器记录；卡片变黄色，产线继续由该任务占用，计划时间保持锁定。按 **Resume production** 会记录恢复时间，可重复暂停／恢复。暂停中按 Done 完成，也会同时结束这次暂停。

详情显示累计已记录停机时间、经过时间扣除已记录停机，以及每次暂停的原因和起止时间。Overview 的 **Recorded downtime** 按当前 planning day 统计各线及合计，即使任务属于前一天也会计算实际落在当天的暂停。多条线同时停机按各线时间相加。旧资料没有暂停记录时显示零“已记录停机”，不表示当时完全没停机。

Report a problem 是问题标记；它不会自动暂停。解决问题也不会自动恢复。经过时间扣除停机不能当作真实有效生产时间或 OEE，计划 utilisation 也不会因这个按钮改变。

## 复制 planning

在 Planning board 按 **More → Copy planning**。默认从前一天复制到当前日期，也可直接修改来源和目标日期。选择产线、勾选卡片，调整数量，并为每张选中卡片填写新的订单编号。取消任务不会列入；订单编号不会沿用旧值。

上方预览显示目标日各线的 MT、计划利用率、结束时间及 Carry-over。确认后整批保存，新卡片排在目标日期同产线最后，状态为未开始；产品、包装、bin 和备注保留，实际时间、实际产量、问题及完成备注清空。原卡片保留。保存失败会保留弹窗草稿；断线时使用 Retry connection，不要重新建立另一批。

## 产品清单

Settings → **Products** 的 **Product catalog** 可搜索、新增、修改及停用／重新启用产品。Code 不分大小写，不能重复；停用产品仍保留在清单里。

新增生产时，在 Product code 输入 code 或名称，再点选匹配产品，系统填写说明。只有新增且尚未输入数量时，才自动套用默认 Bags／Bulk；已输入的数量及旧卡片包装方式会保留。没有匹配项可直接输入新的产品 code，不必先登记清单。修改清单不会改动旧生产记录。

## Overview、History 和报表

Overview 看总量、产线 utilisation、任务状态和需要处理的项目。Utilisation 是排程使用率；实际经过时间包含停机，不能当 OEE。

History 可以同时按日期、产线、状态和关键字筛选。Export 可下载当天 Excel，或选择最多 31 天及指定产线。Excel 新增 Production stops 表，列出原因及时间；当天停机明细只计算该 planning day 内的停机分钟；Actual production 另列整个任务及当天停机时间。日期范围报表列出所选任务的完整暂停。PDF 的任务行显示整个任务资料，当天停机表另外按日界计算。PDF 使用 Print / save as PDF，再在浏览器选择 Save as PDF 和横向。

History 顶部显示全部匹配记录的记录数、完成数、计划 MT（排除取消）以及已记录的实际 MT 和覆盖数。生产记录和活动日志每页 50 条；换筛选或标签会回到第一页。活动日志按自己的关键字及日期统计。新操作会显示 FIELD／BEFORE／AFTER，包含数量、产线、开始／完成、暂停／恢复、产品清单和 Settings 的修改；旧记录保留原来的文字。关键字也能搜索修改前的值。分页只影响画面，报表仍包含所选日期／产线范围的全部记录。

History、Stock 和 Daily stock 在列表上方及下方都能翻页。长表格在列表区域内上下滚动，表头保持可见；窄屏可用 Left／Right 查看其他栏位，右侧操作栏保持可见。换页或筛选会回到表格开头。Orders、Stock、Daily stock 和 History 各自保留当前搜索、筛选、页码及滚动位置；切换导航再回来可以接着查看。Stock 标签及 Daily stock 日期也会保留。这些记忆仅在当前应用会话内有效，刷新浏览器后重置。

Overview 和 Planning board 顶部的 **Planning date** 用于排程及快捷生产报表，切换到其他页面后不会套用到列表。History 的日期输入筛选生产日期（Activity log 则筛选操作日期）；Orders 的日期筛选交货日期，交期天数按今天的马来西亚日期计算。Stock 的 Snapshot date 是当前台账快照生成日期，台账包含所有已入账变动；Inventory baseline 和 Last verified stock count 分别显示基准和最近盘点日期。Daily stock 使用自己的 **Stock date**。这些范围独立，页面会显示当前日期用途。

Export 的 **Excel report** 和 **Print / save as PDF** 使用顶部 Planning date 及全部四条产线，页面搜索、状态、日期筛选和分页不会套用。菜单会列出该日期；**Date range report** 使用弹窗内选定的日期及产线，也不套用页面搜索／状态。完整备份移至 Settings → Backup & recovery → Download backup，包含所有日期的资料，数据库版包括订单及库存台账，离线版包含排程、产品清单和 Settings。

Daily stock 的 **Enter physical count** 会立即打开盘点弹窗，载入所选产品、库存日期及 Medication／FMR 组合。填写实盘数量及调整原因，再确认差异；原台账保留。关闭后回到原记录和滚动位置；未保存的表单会关闭，已经确认的盘点不会撤回。断线时保留弹窗并使用 Retry connection 确认同一次调整。

## 断线或同时修改

出现 Saving 时等待确认。若提示保存无法确认，保留表单，恢复程序/数据库连接后按 Retry connection。同一个请求会重复确认，避免新增两份任务。

若另一位使用者已修改 planning，系统会显示冲突并保留输入。先检查草稿，再按 Reload latest 载入最新资料，重新填写需要修改的内容后保存。系统不会自动覆盖别人的改动。

## 备份和旧资料迁移

Settings → **Backup & recovery** → Download backup 下载整个 workspace JSON。Restore JSON backup 会先预览，再由 Replace workspace 确认替换；它不会合并资料。替换或数据库版 Reset demo 前的一份 workspace 可以下载恢复，但只保留最近一次。

数据库版使用 V10，含手动来源或人工核实资料时使用 V11。旧版恢复前检查缺失资料。没有接收批次的旧单不会自动加入新需求队列。

旧离线资料：在原本浏览器、原本 HTML 路径打开 → 下载 JSON → 在数据库版导入。不会自动迁移。

桌面数据库版会在服务端每24小时自动保存一份工作区 JSON，保留最近14份，存于本机私有数据目录下的 `backups/automatic/`。首次启用立即备份，重启后错过的备份会补做一份；浏览器关闭也会继续，电脑／程序停止期间暂停。Settings → Backup & recovery 可查看最近成功时间、下次备份和失败提示；按 Refresh 更新状态。自动 JSON 可用原有 Restore JSON backup 预览恢复。数据库完整备份仍由 `scripts/backup.ps1` 产生，用于包含数据库结构、请求去重及恢复副本的完整恢复；交接负责人应保留独立副本并验证恢复。


## 从 Excel 导入订单（Orders）

1. 打开 Orders → Import Excel → SAP orders，选择 `.xlsx`／`.xlsm` 文件（最多 5 MB、2,000 行）。
2. 系统读取直接导出的 SAP 文件或 bag order 和 bulk order，只接收 **Goods Issue Date＞马来西亚今天**。例如今天 27 号，接收 28 号及之后的所有日期；今天、更早及无效日期会显示排除数量。先筛日期，再检查符合订单的其他栏位，因此旧单的错误数量不会阻挡本次导入。
3. 日期由服务器决定，只能查看，不能自选。若使用手动列映射，日期栏必须对应 Goods Issue Date，同样接收隔天起所有未来日期。跨过午夜后需要重新预览，已选择的文件会保留。没有符合订单时不会保存空批次。
4. 预览新订单和会跳过的已有订单。差异列出 Saved · retained（保留）与 Excel · skipped（跳过），只供核对，不会覆盖旧值。0、空白（Empty）和未提供（Not provided）分开显示。错误须全部修正才可保存；确认后只添加新订单，不自动排产。
5. 在 Orders 搜寻 DO、客户、物料或描述。快捷视图为 All orders（全部）、Needs production（扣除预留库存及已有未完成排程后仍有缺口）、Ready for pickup（预留现货已覆盖剩余未取数量）及 Needs review（待核对）。没有库存基准的旧订单按关联卡片及生产状态判断。Advanced filters 可展开交期、单位、生产状态、交货状态、逾期及导入批次；快捷视图、搜索和高级筛选同时生效，Clear filters 全部清除。每页 50 条，顶部统计包含所有匹配订单。点击 DO 编号会弹出订单详情，关闭后回到原来的列表位置。主列表分为七栏，将交货日和生产期限放在一起，生产缺口单独突出，取货天数放在状态下。按 Breakdown 展开现货预留、累计生产、已取货及已排未入库数量。Bags 显示整数，MT 保留三位小数，避免小缺口被四舍五入隐藏。主列表会按栏宽换行；窄屏可用表格上方的 Left／Right 按钮左右查看，操作栏固定在右侧。
6. 点 DO 查看完整字段、原始天数、来源版本、Medication、FMR / OMED 和导入历史。

DO no + Material code 是订单唯一组合。已有订单保留业务字段。SAP 观察日期及核对候选可更新，两者与已保存的订单分开。后续文件缺少某订单时，原记录仍会保留。编码中的前导零会保留；Excel 数字精度已经丢失的长编码无法恢复，应在 Excel 中用文本保存。公式需先在 Excel 计算并保存结果。

## 从订单排产

Orders 表格右侧的 Plan（完整操作名称为 Plan production）或 Planning board 的 More → Plan from Orders 使用同一个排产弹窗。选择第一张订单后，可按 Add same-product order 添加相同完整 Material code、包装、袋重、Medication 及 FMR／OMED 的其他订单，逐张填写生产数量，再一起保存为一张卡片。卡片详情以对齐的表格列出每张订单的 DO、客户、交期、分配数量及这张卡片已生产的数量；手机上自动改为逐项排列。多订单卡片在时间轴和列表中有独立的订单数标记。MT 直接作为重量；Bags 按保存的袋重换算。More → Combine cards 可把同日、同线、未开始的兼容订单卡片合并，最前方卡片保留，其余原卡片以取消状态留在 History。已有卡片的来源和分配数量不能手动覆盖；需取消未开始卡片再重新排产。Add production 保留手动新增。

已关联的 Excel 订单不参加 Copy planning，防止同一订单重复生产。不同完整 Material code 会计算换料时间；两张手动卡片沿用原来的前四位产品系列规则。

## 生产、取货和剩余天数

- Start production 直接按服务器当前时间记录。Done 记录生产结束及实际产量；它不会自动确认客户取货。
- 库存关联订单用 Record collection 记录实际取货。旧式外部交付记录请先核对订单详情和台账，不能重复扣货。
- Excel Remark 为 DONE 表示已备齐，OUT 表示已取货；大小写和前后空格不影响识别。其他文字原样保存。矛盾状态显示 Needs review，保留卡片及实际记录。
- Delivery lead days 是距离交货期限的天数。Days of outstanding 在到期当天为 1，次日为 2；全数取货后停止计数。
- 日期按马来西亚自然日计算，周末也算。生产备齐与客户取货分开显示，交货后停止取货逾期警示。
- Reopen delivery 必须填写原因。Delivery recorded at 是系统收到确认的时间，不一定是实际取货时间。

## 班次与备份

四条线默认每天 07:00–19:00。Settings → Workspace 可修改 Planning day starts 和 Daily available hours，画面会预览结束时间，跨午夜时显示 +1 day。按 Save settings 后，从服务器当前马来西亚日期开始采用新工时，重算今天及之后未开始的排程；当天排不下的生产延到下一个工作时段。较早排产日期的计划沿用旧班次，已开始、暂停、完成的计划及实际时间保留。保存工时不会增删卡片或改变数量。Day 显示当班，Full plan 显示跨日分段。排产日期不会因队列延后而被改写，请同时查看计算后的开始日期。

数据库 Download backup 生成版本 7，包含排产、Orders、导入版本、库存流水、接收批次及续做资料。旧版仍可读取，恢复前提示缺少的资料并保留上一份工作区。含订单或库存的备份须在数据库版恢复。

每次导入都应核对文件日期、数量／单位及变更预览，确认后才保存。公开仓库和自动测试只使用虚构工作簿。


## 库存与订单进度

Orders 页面专门查看 Orders；左侧独立的 Stock 页面包含 Stock 和 Daily stock 两个标签。两个页面都可按 Import Excel，明确选择 Baseline import（26th／27th 等自制日期表）或 SAP orders（bag order／bulk order）。空台账首次以 Opening 加每日汇总变动建立库存；已有台账时保存原日报，只有确认差异及原因后才做盘点调整。系统只读数据，不执行宏；Packing bin 汇总不作为可分配库存。

Orders 分开显示订单量、现货预留、累计生产、已取货、仍需生产和已排未入库数量。历史 DONE 表示已备齐，OUT 表示已取走；它们不会再次增加或扣减基准库存。Medication、FMR／OMED 后续由人工维护，SAP 再导入不会覆盖。

新订单由现货预留备齐时显示 **Stock ready**，不再显示已完成生产，也不代表已取货；库存已经足够的部分不会再生成生产需求。顶部统计及 Production 筛选将 Stock ready 与生产完成分开。请核实库存基准和最近盘点日期：若期间有未记录的生产或出货，先核对最新库存，再生成排程。

Generate planning 为当天安排预留 **5–10 分钟**的草稿查看时间，弹窗显示 **Confirm before**。须在最早拟定开始时间之前确认；超过后草稿会保留，但需要 Regenerate draft 以剩余产能重算。保存不会偷偷把整条线往后推，导致超出班次。保存被明确拒绝时会显示具体原因及错误代码。若网络结果不确定，仍使用 Check previous save 核对原请求，避免重复建卡。

每天导入按 DO no + 完整 Material code 识别订单。**只添加新订单，已有订单保留已存字段，差异另行审核。** 即使 SAP 仍显示旧数量、旧交期或旧 DONE／OUT 状态，Dashboard 的数量、交期、状态、手动资料、版本、原导入日期及生产／取货流水都保留。预览中的 Saved · retained 是保留值，Excel · skipped 是不会套用的差异。文件缺少某张订单不会删除或自动标记 OUT。更正已有订单不能靠重新导入；先核对后通过系统允许的人工操作处理。库存盘点对账仍须单独勾选并确认差异。

Stock 的 Manage stock 会弹出管理窗口，关闭后保留列表位置；可以在窗口内修改政策或记录库存变动。Stock 可按产品、策略和 Medication／FMR 筛选，修改 25／50kg 袋重、安全库存及固定／百分比超产设置。袋装、散装独立核算。数字安全库存为 Make for stock；PER ADVICE 为 Make for order；空白政策须确认后才自动补库存。安全库存适用于标准版本，药物／FMR 版本按其独立订单排产。

Orders、Stock 和 Daily stock 的产品主标题统一为 **5220 · 25kg Bags** 或 **5220 · Bulk**，Orders 和 Stock 主表用紧凑行显示，点击产品说明旁的箭头可展开完整说明和 SAP material code；键盘 Tab 后按 Enter 也可展开。Daily stock 和订单选择弹窗保留直接显示完整资料。短编号从 FS 产品说明读取，不截取长 material code。订单说明内已有袋重时优先保留；无法确认袋重则只显示 Bags。

Stock 的标准 Make for stock 库存低于目标时，在 Available 下显示 **Short X Bags／MT**，缺口按「安全库存 − 可用库存」计算。药物／FMR 版本不会混入标准补库存缺口。首次载入显示 Loading，失败时可按 Retry loading stock；刷新期间显示上次成功读取的余额及更新提示，不会把尚未载入的资料当成零或未建立基准。

Daily stock 可选日期查看 Opening、Production、Received、Return、Rework、Issue、Adjustment、Closing，并按 Enter physical count 输入盘点数量及原因，预览差异后确认。SAP orders 只添加符合未来日期的新订单；Baseline import 只保存上方库存及每日变动，不读取下方订单或 Remark。盘点差异须勾选确认并填写原因，生成调整而不覆盖原流水。

切换 Daily stock 日期时，先隐藏旧日期资料，等待新日期完成载入；读取失败可直接重试。若只是产品说明无法读取，日报数量仍按完整 material code 显示，可用 Retry product details 重新取得说明。

## 自动排程与分批生产

草稿默认勾选 **Combine same-product orders with the same Goods Issue Date**：同一交期、相同完整产品及库存组合的订单先组成生产批次，再分配产线，每张卡保留各订单数量。例如可排成 `5220（A＋B）→ 5811 → 较晚交期的 5220（C）`。不会把所有 5220 强制合并；取消勾选即可分开排卡。手动 Add same-product order 或 Combine cards 可自行选择要一起生产的兼容订单，并核对交货日期。相同完整产品及 Medication／FMR 连续生产不额外加换料时间；同样显示 5220 的不同 SAP 产品／包装仍可能需要换料。已有卡片不会自动重新合并。

打开生产卡片后，顶部 **Orders in this batch** 显示订单数、批次总量，以及每张订单的 DO、计划数量、客户、交期和已生产数量。未开始的卡片若有可合并对象，会显示 **Combine with other cards**；当前卡片已勾选，再选择其他卡片，核对交期和总量后确认。一次最多 500 张订单，原卡片保留在 History。旧卡片未保存客户或交期时，从已保存订单补充显示，卡片原数量与来源快照保持不变。

在 Orders 或 Planning board 按 Generate planning，先建立库存基准，再选择排程范围并生成草稿。顺序是：**在制续做 → 较早接收批次的未完成需求 → 新批次需求 → MTS 补库存**，同批次保留首次导入顺序。系统根据兼容现货预留、已取货及已排未入库数量计算缺口；已备齐但还没取货的订单不重复排产，HOLD／CANCEL／待核对订单不自动安排。缺少接收批次的旧订单不会自动混入新需求。

草稿分为 **Continue（续做）／Carry over（结转）／New（新增）**。过期、未开始且未入账的卡片提出原卡改期，保留 ID、数量和订单分配；已开始或有实际产量的卡片保留原 PM 和实际时间，只预约剩余产量所需容量，历史锁定时段不重写。确认后才整批保存，午夜不会自行移动卡片，未涉及的未来卡片保持原位。容量不足的部分列在待排缺口，只有结转而没有新卡也能确认。

四条产线都可生产，沿用 Settings 保存的工时、产能、换料、停机及 Line preferences。需求优先级先于产线偏好；先找最早日期，再选惯用 PM，同日不够便分流到其他 PM，同等惯用 PM 选预计较早完成的。修改规则后重新生成草稿，已确认卡片不自动搬动。新增卡片仍可修改数量、日期和产线；袋数保持整数。

开始后，在卡片内 Record production quantity 填本次新增产量及日期，可分次入库。Done 填最终累计产量，包括已入账部分，系统只补差额。订单内 Record collection 填本次取货数量；全部取完才 OUT。Stock 的流水可 Correct output 或 Reverse collection，必须填写原因，原记录保留。

数据库备份现为版本 7。恢复旧版本会提示其缺少的库存、接收批次或续做资料，并保留完整副本。原有示范卡片不会自动产生真实库存流水。最近盘点日期仅是库存核对边界，之后实际发生的生产、取货及调整仍须录入。

## Settings 标签与卡片预览

Settings 的业务配置包括 Workspace、Production rules、Unavailable periods、Products、Stock policies（数据库版）及 Backup & recovery。切换这些标签保留输入草稿，页面上方会固定显示 Save settings 和未保存提示。MT/hr 决定一批货需要多少生产时间；每日工时决定一天可以排多少生产。例如每小时 10 MT，8 小时最多安排 80 MT，12 小时最多安排 120 MT，换料及停机另行扣除。Save settings 保存工作区、产能、产线偏好及停机列表；产品清单和库存政策各自保存，互不覆盖。如果其他标签有无效栏位，保存会自动打开对应标签并聚焦栏位。离开 Settings 页面前，如工作时间、产能或停机列表尚未保存，会询问是否放弃；取消可继续编辑，确认才离开。刷新或关闭浏览器也会使用浏览器的未保存提醒。产品及库存表单仍各自保存。

排程卡片太窄时，鼠标悬停或用 Tab 聚焦可预览完整产品编号、说明、数量、订单、完整计划起止日期、状态及 bin。Escape 收起预览，Enter／点击打开完整详情；Space 开始键盘移动，方向键移动，Escape 取消移动。触屏继续点击查看详情，长按拖动。

生产卡片标题从产品说明提取短编号，例如 `FS 5220 BROILER FIN PELLET II IN BULK` 显示为 `5220`，不会从长 Material code 的中间截取数字。详情下方仍显示完整 Material code 和产品说明；库存及导入匹配继续使用完整编号。
合并卡片的实际产量只入库一次，按详情中的订单顺序分配，超过分配总数的部分计入库存。分批记录产量后，Done 输入最终累计数量，避免重复入库。

自动草稿的订单分配量与额外库存分开显示。例如现货 30、订单 100、预设多生产 20，卡片总量为 90，其中订单分配 70、额外库存 20。展开 order allocation 可核对或调整；拆分卡片不会重复添加余量，未能安排的余量也会列在 Unscheduled demand。


## 保存及继续自动排程草稿

在 Generate planning 生成并调整草稿后，可按 **Save draft to this browser**。这一步只保存到当前浏览器及网址，不会建立生产卡片，也不会共享给其他人或进入数据库备份。关闭弹窗或刷新页面后，再打开 Generate planning，按 **Resume saved draft** 继续；每个浏览器／网址保留一份草稿。清除浏览器资料会移除草稿，换电脑或换网址也不会自动带过去。

尚未保存的已生成草稿，在关闭、Escape 或离开前会提醒。若订单、库存、排程或 Settings 有变动，或计划日期已过去，旧草稿可保留查看，但必须重新生成后才能 Confirm。重新生成会替换当前预览，手动调整需重新核对。其他标签页修改同一份草稿时，编辑会暂停；按 **Load latest browser draft** 载入后再继续。

**Confirm** 才将卡片整批保存到 PostgreSQL。请求发出前会保留原请求编号；断线时先用 Retry connection 确认，刷新后可用 **Check previous save** 检查同一请求，不能另建一批。确认过的请求重复检查不会重复建卡。如果浏览器禁止或没有空间保存草稿，画面会报错并保留当前输入；此时不会发出新批次请求。损坏的浏览器草稿需要明确按 Discard 后才能重新保存。

## 实时进度、指定日期工时与导入审核

Planning 的 Now 线表示当前马来西亚时间，只在所查看的时间范围内显示。关联库存的运行／完成卡片会显示实际入库进度，例如 **40 / 100 Bags**；MT 保留三位小数。它来自已记录的产量，不会根据经过时间自动增加。

至少有三次递增的实时产量记录、涵盖至少 15 分钟有效生产时间，而且最后一次不超过 20 分钟时，才显示 **Estimated finish** 及预计提前／延迟。暂停、更正、过期数据或记录不足时不显示不可靠的预计时间。Done 补录的最终数量不会伪装成实时速度样本。断网后保留的数字会标记 last known，可用 Retry progress 重试。

临时加班／停线：Settings → Unavailable periods → **Date-specific working hours**。选今天或未来日期，逐线选择 Use normal calendar、Custom hours 或 Closed，填写原因后 Apply date hours。比如只让 PM1／PM2 加班至 21:00，其余线 Closed；第二天仍用正常班次。先保存普通 Settings 草稿，再应用日期工时。已有实际开始／完成的时段保持锁定；修改后重新生成未确认的排程草稿。

Excel 重复订单仍不会自动覆盖。差异保存于 Orders → **Import review queue**：打开记录，对照 Current 与 Imported candidate，勾选已核对字段，填写原因，再 Apply selected fields；不采用的差异可填写原因后 Dismiss review。DO、完整 Material code、单位和受保护字段不可覆盖。已有预留／排程／实际生产／取货时，不允许直接改订单数量。审核更正新增来源版本，历史卡片及库存流水保留原记录。

备份包含审核、接收批次、续做计划、交班及已有的 SAP 比对历史。恢复前检查缺失资料并保留独立副本。

## 两种 Excel 导入与历史衔接

按 Import Excel 后先选来源，切换来源不会清掉尚未保存的文件和草稿。弹窗内容独立滚动，底部确认按钮保持可见；Cancel／Escape 关闭后回到原清单。

- **Baseline import**：选择自制的 26th、27th 等日期表，可多份按日期预览。**只读取上方库存和每日变动**，完全忽略下方订单、Remark、Medication 和 FMR／OMED；不会建单、改状态、改预留或判断订单缺失。下方 DONE／CANCEL 即使没有日期，也不会影响库存导入。空台账首批记录 Opening 和每日汇总变动；已有台账时只保存原日报，确认差异及原因后才调整余额，不重放全天生产或出货。
- **SAP orders**：读取 bag order／bulk order，接收晚于服务器马来西亚今天的所有 Goods Issue Date。只添加新 DO＋完整 Material 组合；旧单数量、日期、人工字段及执行状态保留，差异进入审核。首次接收的批次日期和顺序固定，重复导入不会把旧单提升成新优先级。文件没有某张单，不代表删除、取消或 OUT。

DONE 是已备齐，OUT 是已取走，CANCEL 是取消，HOLD 是暂缓。现有历史及人工控制仍保留，但新 Baseline 不再导入或推断这些订单状态，也不因日期表缺单而改成待核对。订单详情的 Planning control 可填写原因后处理；实际取货继续用 Record collection 扣库存，未知实际时间保持未知。

Stock、Daily stock和Stock policies都有All packaging／Bags／Bulk筛选，切换筛选回第一页。产品简称保留FS后完整数字及字母后缀，例如5220CCB；完整SAP Material仍可展开查看，也继续用于库存和订单匹配。

## 拆分生产卡片

打开未开始卡片，按**Split card / quantities**。可把不同订单分开，或把同一订单的一部分数量放到另一张卡片；每张分别选日期、产线、bin和备注。每张订单及额外补库存数量的remaining都必须为零，不能凭拆卡增加或减少数量。预览显示调整后各线负荷及结束时间。

保存后原卡片保留为取消，子卡片记录来源；拆卡不会入库。已有实际产量、已开始或锁定的卡片不能拆。拆后的同订单部分可在同日同线、完整产品／包装／药物版本一致时重新Combine，数量合回同一订单明细。旧卡片资料版本不同则需先核对。操作失败或冲突保留草稿，按现有Retry connection流程重试。

恢复不含交班记录的旧备份会清空现有交班记录。先下载完整备份，核对预览后再决定是否替换。

## 设置惯用 PM

Settings → Production rules → **Line preferences** 可搜索、新增、修改、删除产品规则，选择多个同等优先的 PM，调整未列产品的默认 PM，或关闭偏好。修改与产能设置一起按 **Save settings**，离开前仍有未保存提示。

| 完整简称 | 包装 | 同等优先 PM |
| --- | --- | --- |
| 5220、5220M | Bags | PM1 |
| 5220 | Bulk | PM1、PM4 |
| 5811、5211 | Bags | PM2 |
| 5210 | Bags | PM2、PM3 |
| 5210 | Bulk | PM2 |
| 5222 | Bags | PM2、PM4 |
| 其他产品／包装 | 对应包装 | PM3 |

5220M、5220MER、5220CCB 精确区分，不按前缀混用，也不改变袋重、Medication／FMR 的库存隔离。草稿会显示惯用 PM 或容量分流，负责人仍可调整新增卡片的产线。

## 历史库存规则升级的维护说明

此前库存规则升级时，重新开始由本机维护流程完成，不提供公开清空按钮。新工作区先导入库存，再导入未来日期的 SAP 订单；没有库存基准时 Generate 会提示先导入库存。本次桌面版迁移保留现有订单、排程、库存和历史，不会再次清空或重放旧 Excel。DataGrip 的本机端口保持 **5434**。
