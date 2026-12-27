# 10 实现边界

## 从值到组件

1. 在 src/styles/tokens.css 定义决策。浅色手选和媒体查询的属性集与值必须相同。组件禁止直接分支判断 prefers-color-scheme。
2. tailwind.css 只引入 theme、utilities 和动画，保留项目 reset。@theme inline 将语义别名映射到工具类。--input 取 --card-ring，--ring 取 --accent。shadow-card 取 --card-shadow，shadow-popover 取 --shadow。
3. 组件用 cn 合并 className。Button、Badge 用 CVA 声明有限 variant，组合状态如 mute 与 on 用 compoundVariants。禁止运行时拼接 Tailwind 类名。
4. 允许任意值表达变量、真实几何约束和动态 tone。例如 text-[length:var(--text-control)]、w-[min(420px,88vw)]。重复出现的字号和混色要提取，禁止用任意颜色绕开主题。

## 层叠和迁移

main 和 panel 都按 tailwind、tokens、base、window 加载，最后分别引入 tools 与 panel。window.css 按 shell、metrics、maps、applications、settings、sound、history、ports-share、performance 导入 parts。公共 reset 在 base 层，Chip 在 components 层，业务布局用普通 CSS。未分层规则会覆盖工具类，禁止用全局 .grid 和 .sr-only 重定义工具。

主标签的 ui-tab 负责外观，Panel 和 Settings 复用样式但保留各自标记。Button chip 提供 ui-chip，ToggleChip 用 data-state=on，独立开关式按钮用 aria-pressed。性能模式仅提供轨道。例外是窗口控制、行退出和面板固定按钮，几何由宿主决定。

## 完成条件

新组件接入前保留原选择器作为兼容入口。B、C 接入 Switch、NumberField、Alert 后，检索调用方再删除无引用的兼容选择器。迁移须覆盖错误、禁用、键盘、主题和窄宽度，并运行 build、test、check:css。变量检查只能证明存在定义，不能证明取值、层叠或对比度正确。
