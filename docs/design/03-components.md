# 03 组件目录

实现均在 src/components/ui。React 属性沿用底层元素或 Radix primitive。没有通用 size 属性，禁止向封装传入假定存在的尺寸变体。

|文件与名称|用途与调用约定|尺寸、状态与组合|
|---|---|---|
|button · Button|variant 为 tool（默认）、chip、primary、danger、mute。asChild 使用 Slot|tool 高 26px，mute 为 24px 方形且支持 on，chip 字号 11.5px，主操作和危险操作 12.5px。禁用时不接收指针|
|badge · Badge|span 的 variant 为 default、accent、faint、danger、warn、note|10.5px，行高 leading-4，note 用虚线。仅传达状态，禁止替代按钮|
|card · Card|section 接受 tone，搭配 CardHeader、CardTitle、CardTools|18px 圆角，tone 有值时添加顶部 h-0.5 色条。标题尾部放操作|
|tabs · Tabs|受控 value、onValueChange，TabsList 内放 TabsTrigger，TabsContent 使用相同 value|主标签 12.5px，按 active 染色。禁止覆盖隐藏面板的 display|
|toggle-group · ToggleGroup|type 取 single 或 multiple，内部用带 value 的 ToggleChip|沿用 Button chip，间距 3px，可换行。on 状态取 tone 或 accent|
|select · Select|value、onValueChange，SelectTrigger 包 SelectValue，SelectContent 包带 value 的 SelectItem|触发器最小 150px，弹层支持 popper 定位，区分高亮、选中、禁用|
|slider · Slider|value 为数字数组，onValueChange 更新，label 命名滑块，overlay 放实时电平|18px 命中带、13px 滑块。单滑块，覆盖层必须裁在轨道里|
|tooltip · Hint|label、delayDuration 和单个触发子元素。可直接组装 TooltipProvider、Tooltip、TooltipTrigger、TooltipContent|默认 sideOffset 为 6px。TooltipReset 改变时关闭旧提示|
|dialog · Dialog|open、onOpenChange，DialogContent 必传 label。Header、Title、Description、Actions、Close 均带 Dialog 前缀|宽度 min(420px,88vw)，内边距 22px。危险操作将取消放在首个安全焦点|
|sheet · Sheet|open、onOpenChange，SheetContent 传 label，SheetClose 关闭|右侧详情宽 min(460px,92vw)，保留读屏标题|
|switch · Switch|checked、onCheckedChange(boolean)，支持 disabled、aria-label 和原生 input 属性|34×19px，滑块 15px。受控 checkbox 带 switch 角色，待业务接入|
|number-field · NumberField|传字符串 value、onChange、onBlur、onKeyDown，可传 suffix、error、inputMode|74px 文本框，默认 decimal。错误关联到输入，解析和提交由调用方负责，待接入|
|alert · Alert|variant 默认 danger，另有 warning，内容通过 children 提供|12px 文字，前者 role=alert，后者 role=status。待接入|

## 主题与验收

共享语义前景与背景，切换主题后检查打开的浮层。例外是托盘原生按钮沿用共享导航视觉，键盘逻辑仍由宿主负责。逐个覆盖默认、焦点、选中、禁用和错误状态，确认没有失去名称或重复触发。
