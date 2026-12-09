# 主机导入和导出

在首页的协议分类、主机树分组或网格分组上右键，选择“导入主机…”。
选择来源格式和文件后会出现预览，核对名称、协议、地址、端口、用户名和分组后点击“确认导入”。
取消预览不会写入数据。搜索只用于查看预览，确认导入会导入预览中的全部条目。

仅导入与当前协议分类匹配的会话，其他协议及无效记录计入跳过数量。
导入会创建新副本，保留已有主机。分组位于右键选中的目标分组内。
同一批文件总大小不得超过 8 MB，最多选择 1024 个文件，解析后最多 20000 项。
如果源文件在预览后发生变化，需要重新预览。

| 来源 | 支持的文件 |
| --- | --- |
| Netape | 主机备份 JSON |
| CSV | 带表头的 CSV 或 TSV |
| Xshell | 单个或多个 .xsh 会话文件 |
| PuTTY | Sessions 注册表分支导出的 .reg 文件，不执行注册表导入 |
| electerm | 书签备份 JSON，支持单个书签、书签数组及 bookmarks/bookmarkGroups |
| FinalShell | 单个或多个 *_connect_config.json，支持 SSH 连接字段 |
| WindTerm | user.sessions 或具有相同字段的 JSON |
| SecureCRT | 配置导出 XML 或单个、多个会话 .ini |
| OpenSSH | .ssh/config 中明确命名的 Host 别名 |
| MobaXterm | .mxtsessions、.moba 或 MobaXterm.ini 中的 SSH、Telnet 会话 |

第三方导入迁移基础连接信息，不迁移其他客户端的加密密码、私钥、登录脚本及高级终端设置。
OpenSSH 导入读取 HostName、User 和 Port，不展开通配符或 Include，也不执行 Match、ProxyCommand。
Xshell 的压缩导出包需要先取得 .xsh 会话文件。
不同客户端版本的文件结构可能有差异，正式导入前请核对预览。

## CSV

右键选择“导出 CSV…”可导出当前分类或分组中的主机。
文件使用带 BOM 的 UTF-8，包含名称、地址、端口、用户名、协议、分组和备注。
不包含密码、私钥和跳板机关系。保留复杂主机配置和跳板机关系请使用 JSON。

CSV 导入支持英文和中文表头，至少需要 Host 或地址列。
端口和协议未提供时默认使用 SSH/22。分组列支持用 / 分隔多级目录。
逗号、制表符、分号分隔均可，支持引号、字段内换行和中文。

```csv
Name,Host,Port,Username,Protocol,Group,Remark
Web,192.0.2.10,22,deploy,SSH,生产环境/Web,应用服务
Database,192.0.2.11,2222,admin,SSH,生产环境/数据库,数据服务
```

导出的 CSV 会转义可能被表格工具作为公式执行的文本。
Netape 重新导入自己的 CSV 时还原这些文本和分组名称。
