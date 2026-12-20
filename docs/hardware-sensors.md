# 温度与风扇数据来源

Windows 固件热区单独显示。它可能覆盖多个设备，不能当成 CPU 封装或主板温度。NVIDIA NVML 的百分比和每个风扇的目标 RPM 均由驱动报告，不能证明风扇实际转动。显卡未提供的值保持空缺。

## 接入已有的 LibreHardwareMonitor

在已配置且可信的本机环境中，确认 LibreHardwareMonitor 的 Web 服务仅监听回环地址，且只允许可信的本机用户访问。该服务还包含硬件控制接口，请勿将它暴露到局域网或互联网。如果无法确认访问范围，请保持此选项关闭。

打开 Meerkat 的「设置 → 通用 → LibreHardwareMonitor」。默认关闭。启用后只读取 http://127.0.0.1:8085/data.json ，不会启动第三方程序、开启监听、安装驱动、请求控制接口、发送凭据或跟随重定向。需要身份验证或端口不同的来源暂不支持。

温度页会列出具名 CPU 封装、主板温度通道和风扇 RPM。实际覆盖取决于来源和设备。接收时间指 Meerkat 收到数据的时间。正常情况下每两秒读取一次，失败时清空旧值并降低重试频率。关闭选项后不再请求。

## 验证

- 在 src-tauri 下运行 cargo test metrics::libre 验证本机临时端口的合成数据，包括零转速、空值和温度单位。
- 在 Windows 下运行 cargo test local_thermal_probe -- --ignored --nocapture ，只读验证本机固件热区与 NVML 接口。

[LibreHardwareMonitor JSON 格式](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/blob/v0.9.6/LibreHardwareMonitor/Utilities/HttpServer.cs#L786-L831) · [NVML 风扇接口](https://docs.nvidia.com/deploy/nvml-api/latest/api/group__nvmlDeviceQueries.html)
