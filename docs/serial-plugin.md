# 串口插件 / Serial plugin

在 Netape 1.0.2 或更新版本中，从「设置 → 插件」安装 Serial。在首页新建主机并选择「串口」。用设备输入框旁的刷新图标更新设备列表，也可以直接输入设备名。Windows 通常用 `COM3` 等名称，macOS 常见 `/dev/cu.usbserial-*`，Linux 常见 `/dev/ttyUSB0` 或 `/dev/ttyACM0`。

默认使用 9600 波特、8 数据位、1 停止位、无校验、无流控。按设备要求设置这些参数以及终端编码。打开已保存的连接即可在终端中收发数据。串口被其他程序占用时，关闭该程序的连接再重连。Linux 上也需要当前账户有权访问对应设备。

校验位的 Mark 固定为 1，Space 固定为 0。两种模式需要支持该功能的串口驱动、Serial 1.0.1 或更新版本，以及提供这些选项的 Netape 版本。目前支持 Windows 和 Linux。

Install Serial from **Settings → Plugins** in Netape 1.0.2 or later. Create a Serial host, refresh the list of ports, or enter the device name manually. Match the device's baud rate, data bits, stop bits, parity, flow control and text encoding. Open the saved host to use the serial terminal. Mark (always 1) and Space (always 0) require a compatible Windows or Linux driver, Serial 1.0.1 or later, and a Netape version that offers those options.
