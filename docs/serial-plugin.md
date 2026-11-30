# 串口插件 / Serial plugin

在 Netape 1.0.2 或更新版本中，从「设置 → 插件」安装 Serial 1.0.0。在首页新建主机并选择「串口」。点「检测串口」更新设备列表，也可以直接输入设备名。Windows 通常用 `COM3` 等名称，macOS 常见 `/dev/cu.usbserial-*`，Linux 常见 `/dev/ttyUSB0` 或 `/dev/ttyACM0`。

默认使用 9600 波特、8 数据位、1 停止位、无校验、无流控。按设备要求设置这些参数以及终端编码。打开已保存的连接即可在终端中收发数据。串口被其他程序占用时，关闭该程序的连接再重连。Linux 上也需要当前账户有权访问对应设备。

Install Serial 1.0.0 from **Settings → Plugins** in Netape 1.0.2 or later. Create a Serial host, scan for ports, or enter the device name manually. Match the device's baud rate, data bits, stop bits, parity, flow control and text encoding. Open the saved host to use the serial terminal.
