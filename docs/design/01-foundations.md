# 01 基础样式

## 主题与用途

根元素 data-theme 取 dark 或 light。auto 移除该属性，浅色媒体查询覆盖深色默认值。store 同步 .dark。禁止页面单独读取系统配色来覆盖手选主题。

同一组 token 在两套作用域下取值不同。主窗口在 <html> 上设 data-meerkat="window"，走窗口 chrome 作用域；托盘面板不设，走基础作用域。复算对比度时必须按“作用域 × 主题 × 实际合成背景”分别计算，一个作用域的数值不能替另一个作用域背书。

|tokens.css 角色|深色|浅色|窗口 chrome 作用域|
|---|---|---|---|
|bg / bg-deep|#131315 / #0e0e10|#f5f5f7 / #ffffff|bg 取 --window-bg：#1b1d20 / #fafbfc；bg-deep 同左|
|surface / surface-2 / surface-3|#1f1f22 / #27272b / #2f2f34|#ffffff / #f5f5f7 / #e8e8ed|surface 同左；surface-2、surface-3 由 --text 与窗口 --bg 混出：#26282b、#313336 / #eff0f1、#e4e5e6|
|raised|#1a1a1d|#ffffff|同左|
|text / text-2 / text-3|#f5f5f7 / #a1a1a6 / #6e6e73|#1d1d1f / #6e6e73 / #a1a1a6|text 同左；text-2、text-3 由 --text 与窗口 --bg 混出：#c5c5c8、#afb0b2 / #4e4e50、#646466|
|accent / accent-ink|#0a84ff / 白|#007aff / 白|accent 取 --window-accent：#75baff / #005fb8|
|line / line-strong|白 10.2% / 14%|黑 7.8% / 16%|由 --text 与窗口 --bg 混出：12% / 24%|
|card-ring|白 10.2%|黑 14%|同左|
|ink-secondary / badge-danger|#bcbcc4 / #ffaaa4|#55555b / #971d18|ink-secondary 由 --text 与窗口 --bg 以 74% 重混得到：#bcbdbf / #565758；badge-danger 同左|

--m-danger 为 #ff5a50，--m-warn 为 #ffcf5c。两者用于提示色和混色底。

## 墨阶

三个角色，不可互换。

- --text：正文、标签、读数的主前景。
- --text-2：承载信息的次级前景。小标签、说明、提示、空态、单位注记、小号数值都属于这一级。它是允许承载文字的最低一级，在两套作用域、两种主题、每一个真实底色上都必须达到 4.5∶1。基础作用域浅色主题下 --text-2 为 #6e6e73，在 --raised 卡片上 5.07∶1；窗口作用域浅色主题下为 #4e4e50，在窗口底色上 8.04∶1。
- --text-3：墨阶最后一级，只做装饰：图表描边、虚线或点状边框、网格线、滚动条 thumb、重复旁边标签的圆点。它不承载文字。基础作用域浅色主题下它只有 2.57∶1，托盘面板不得用它写任何字。
- --ink-secondary：chip、badge 与状态文字的独立前景。chip 坐在带色底上，要在自己的底色上保持对比度，因此不借用墨阶的任何一级。窗口作用域下由 --text 与窗口 --bg 重混得到，而不是继承基础作用域那个按应用底色调好的字面量。

不新增第四级：基础作用域浅色主题下，能同时满足 4.5∶1 的第三级亮度区间只有 0.0072 宽，唯一候选与 --text-2 的肉眼差别在 ΔL 0.003，无法分辨。第三级文字就是 --text-2。

--ring 跟随 accent，供焦点使用。

## 字体和节奏

UI 优先 Segoe UI Variable Text，标题与数字优先 Segoe UI Variable Display。回退到 Segoe UI 和系统字体。.num 使用 tabular-nums 和 0.02em 字距。

|前缀|后缀顺序|值（字号与间距为 px）|
|---|---|---|
|--text-|badge、caption、chip、detail、control、body|10.5、11、11.5、12、12.5、13|
|--text-|title、stat、metric、hero|15、18、21、44|
|--weight-|medium、value、strong、heading、figure|500、550、600、650、700|
|--leading-|figure、tight、body、relaxed|1、1.1、1.45、1.5|
|--sp-|1 至 6|4、8、12、16、22、30|
|--r-|xs、sm、md、row、lg、card、panel、pill|4、7、11、12、16、18、28、999|

## 层次与验收

并列卡片只用 --card-shadow 的 1px 环。浮层例外，--shadow 在环外叠加偏移 0 30px、模糊 80px、扩展 -20px 的投影。将系统切为浅色后对比手选浅色，卡片边缘、焦点和浮层应分别一致。
