# 云端工具环境

[文档导航](README.md)

适用于 Agent Server 的 E2B 云端 Bash。默认关闭，不影响本地工具。管理员在该节点现有 SANDBOX_* 配置的同一来源设置 SANDBOX_ENVIRONMENT。配置对该节点所有云端 Bash 目标生效。不同业务要求应分节点配置。多个实例使用相同定义才能接手同一目标。

下面的例子为离线 Python 报表任务创建独立解释器，要求镜像包含 Python 3 和 venv。任务可用 /tmp/navi-report/bin/python 运行脚本。

```dotenv
SANDBOX_ENVIRONMENT='{"id":"reports","version":"1","check":"test -x /tmp/navi-report/bin/python || exit 10; /tmp/navi-report/bin/python -I -c \"import csv, json, statistics\"","prepare":"python3 -m venv --without-pip /tmp/navi-report"}'
```

1. 首次连接时，先验证挂载、恢复文件并完成可选 Git 检出，再以普通用户从 / 运行 check。返回 0 即可执行工具。仅新实例返回 10 时执行一次 prepare，再次检查必须返回 0。其他退出码均阻止工具。每次重连都复核，复用实例缺少依赖时不重复安装。
2. 定义的四个字段全部必填。id 和 version 最长 40 个 ASCII 字符，脚本各限 8192 字符。版本与脚本共同参与目标指纹。升级时保留旧配置节点供原会话使用，新建会话使用新目标。前后端和实例池需一起升级到 workspace-v7-shared。
3. 使用受信任的管理员脚本，禁止内嵌密钥。脚本运行在云端普通用户下，清空继承环境，只提供 PATH 和 HOME。网络沿用沙箱策略。安装外部依赖时固定来源、版本和校验值，显式指定缓存目录及镜像地址。不要执行仓库提供的初始化脚本，也不要信任工作区中的就绪标志。建议仅写实例临时目录。此功能不管理宿主机、交互终端、外部业务服务或模型推理。
4. 执行详情的准备环境步骤记录检查、安装、复核中的当前或最后阶段，并保留定义摘要、实例摘要、可选源码基线及退出码。不会记录准备命令及标准输出。取消或连接中断时可能已有部分写入。先核对执行记录、云端进程和工作文件，必要时确认旧实例释放再显式创建新任务。取消时若事件流先断开，界面保留最后一步并标记结果待确认。

本地回归运行 `pnpm exec vitest run tests/unit/environment.test.ts`。真实云端可按[工作区验收](workspace.md#跨实例验收)验证新实例与重建后的检查。
