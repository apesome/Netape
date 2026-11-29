# S3 插件 / S3 plugin

在 Netape 1.0.1 或更新版本中，从「设置 → 插件」安装 S3 1.0.0，然后新建主机并选择 S3。每个连接对应一个已有存储桶，起始前缀可选。

On Netape 1.0.1 or later, install S3 1.0.0 from **Settings → Plugins**, create a host and select **S3**. Each connection points to an existing bucket and can start at an optional prefix.

| 服务 / Service | 端点 / Endpoint | 区域 / Region | 寻址 / Addressing |
| --- | --- | --- | --- |
| AWS S3 | 留空 / Leave blank | 目标桶区域 / Bucket region | 自动 / Automatic |
| MinIO | S3 API URL, e.g. `http://127.0.0.1:9000` | 服务设置 / Server region (default `us-east-1`) | 路径式 / Path style |
| S3-compatible | 服务商提供的 S3 API URL / Provider's API URL | 服务商要求 / Provider's signing region | 取决于服务商 / As required by provider |

填写 Access Key ID 和 Secret Access Key。临时凭证还需要 Session Token。密钥和会话令牌保存在本机系统凭据库，需要在每台设备上分别填写。浏览需要桶的列表权限，读写和删除操作需要对应的对象权限。

Enter the Access Key ID and Secret Access Key. Add the session token for temporary credentials. The system credential store keeps the secret and token on each device. Browsing requires list permission on the bucket. Object operations require the corresponding read, write or delete permissions.

可分页浏览、上传和下载对象，较大的文件自动分段上传。支持新建空对象和文件夹、重命名对象、删除对象和空文件夹。文件夹递归传输、批量重命名和移除非空文件夹暂未提供。

Netape lists objects across pages and transfers files with progress reporting. Larger uploads use multipart transfers. You can create empty objects and folders, rename individual objects, and remove objects or empty folders. Recursive folder transfers, bulk renames, and removal of non-empty folders are currently unavailable.
