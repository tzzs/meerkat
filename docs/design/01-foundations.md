# 01 基础样式

## 主题与用途

根元素 data-theme 取 dark 或 light。auto 移除该属性，浅色媒体查询覆盖深色默认值。store 同步 .dark。禁止页面单独读取系统配色来覆盖手选主题。

|tokens.css 角色|深色|浅色|
|---|---|---|
|bg / bg-deep|#131315 / #0e0e10|#f5f5f7 / #ffffff|
|surface / surface-2 / surface-3|#1f1f22 / #27272b / #2f2f34|#ffffff / #f5f5f7 / #e8e8ed|
|raised|#1a1a1d|#ffffff|
|text / text-2 / text-3|#f5f5f7 / #a1a1a6 / #6e6e73|#1d1d1f / #6e6e73 / #a1a1a6|
|accent / accent-ink|#0a84ff / 白|#007aff / 白|
|line / line-strong|白 10.2% / 14%|黑 7.8% / 16%|
|card-ring|白 10.2%|黑 14%|
|ink-secondary / badge-danger|#bcbcc4 / #ffaaa4|#55555b / #971d18|

--m-danger 为 #ff5a50，--m-warn 为 #ffcf5c。两者用于提示色和混色底。小字号状态文字与 badge 共用 --ink-secondary 前景，不与 --text-3 混用。--ring 跟随 accent，供焦点使用。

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
