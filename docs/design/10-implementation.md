# 10 实现边界

## 从值到组件

1. 在 src/styles/tokens.css 定义决策。浅色手选和媒体查询的属性集与值必须相同。组件禁止直接分支判断 prefers-color-scheme。
2. tailwind.css 只引入 theme、utilities 和动画，保留项目 reset。@theme inline 将语义别名映射到工具类。--input 取 --card-ring，--ring 取 --accent。shadow-card 取 --card-shadow，shadow-popover 取 --shadow。
3. 组件用 cn 合并 className。Button、Badge 用 CVA 声明有限 variant，组合状态如 mute 与 on 用 compoundVariants。禁止运行时拼接 Tailwind 类名。
4. 允许任意值表达变量、真实几何约束和动态 tone。例如 text-[length:var(--text-control)]、w-[min(420px,88vw)]。重复出现的字号和混色要提取，禁止用任意颜色绕开主题。

## 层叠和迁移

main 和 panel 都按 tailwind、tokens、base、window 加载，最后分别引入 tools 与 panel。window.css 按 shell、metrics、maps、applications、settings、sound、history、ports-share、performance 导入 parts。公共 reset 在 base 层，Chip 在 components 层，业务布局用普通 CSS。未分层规则会覆盖工具类，禁止用全局 .grid 和 .sr-only 重定义工具。

## 两个入口的作用域

src/main.tsx 在渲染前给 document.documentElement 设 data-meerkat="window"，src/panel.tsx 不设。于是主窗口解析 :root[data-meerkat="window"]，托盘面板解析基础 :root，两者的 token 取值不同：--text-2 在基础作用域浅色主题下是 #6e6e73，在窗口作用域浅色主题下是 #4e4e50；--text-3 分别是 #a1a1a6 与 #646466。

任何按 token 名写的样式都不能假定取值：改一个 token 会同时影响两个入口，且影响的方式不同。要让某条规则只在一个入口生效，用 .panel 或 [data-meerkat="window"] 显式限定作用域。

## 对比度的验收方法

本轮（2026-12-29）用两段脚本做验收，两段都在仓库外，不进版本库：

1. 静态推导：读 tokens.css，按作用域解析 color-mix 的取值，算出四个作用域（面板深浅、窗口深浅）在每一个真实底色上的比值。用途是筛出候选问题，不是结论。
2. 真实渲染复算：pnpm tauri dev 加 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9334 起应用，用 CDP 取元素的计算样式，沿祖先链合成实际背景色，算出比值；同时按页面和主题截图。

变量检查只能证明存在定义，不能证明取值、层叠或对比度正确。同理，check:css 只检查某个变量在样式表里被定义过，不检查它在每个作用域里都被定义——窗口作用域独有的 --surface-group、--selected 在基础作用域里没有定义，面板目前不读它们，但新增读这两个变量的面板样式时必须先补定义。

主标签的 ui-tab 负责外观，Panel 和 Settings 复用样式但保留各自标记。Button chip 提供 ui-chip，ToggleChip 用 data-state=on，独立开关式按钮用 aria-pressed。性能模式仅提供轨道。例外是窗口控制、行退出和面板固定按钮，几何由宿主决定。

## 完成条件

新组件接入前保留原选择器作为兼容入口。B、C 接入 Switch、NumberField、Alert 后，检索调用方再删除无引用的兼容选择器。迁移须覆盖错误、禁用、键盘、主题和窄宽度，并运行 build、test、check:css。变量检查只能证明存在定义，不能证明取值、层叠或对比度正确。
