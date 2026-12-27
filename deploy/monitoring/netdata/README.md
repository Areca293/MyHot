# Linux 主机监控

1. 登录 [Netdata Cloud](https://learn.netdata.cloud/docs/netdata-cloud/netdata-plans-%26-billing)，用 Community 的一个节点（最多五个）。进入 Space → Connect Nodes → Docker，复制 Claim Token 和 Room ID。切到本目录，执行 `umask 077; cp .env.example .env`，在 .env 填入这两项及控制台给出的 URL。
2. 执行 `docker compose up -d`。确认节点在线，在个人通知偏好选择该 Space 和 Room，启用 Email 的 Warning、Critical 与恢复通知。试用期结束后再核对一次。
3. 检查 Alerts 中 myhot_disk、myhot_ram、myhot_cpu、myhot_container_memory。若启用 Swap，再看 myhot_swap。用 `df -h / "$(docker info --format '{{.DockerRootDir}}')"` 核对挂载点。磁盘模板覆盖全部可见文件系统，Docker 与根分区相同时只需一张图。用 `docker compose -f ../../../docker-compose.yml ps --no-trunc` 核对 db、api、worker、web、media 五个 cgroup。未授权 Docker socket 时可能显示容器 ID。缺图时检查宿主机 cgroup 与内存控制器，不能视为健康。
4. 先用控制台测试邮件。验证事件链可在维护窗口临时把 myhot_cpu 的 warning 改为 `$this >= 0`，运行 `docker compose exec netdata netdatacli reload-health`，核对告警，再改回 85 并重载，确认恢复。不要对生产机施加负载。
5. 备用查看方式为 `ssh -N -L 19999:127.0.0.1:19999 <运维账号>@<生产服务器>`，浏览器打开 http://127.0.0.1:19999。只需允许 Agent 出站访问 Cloud。

[Docker 采集](https://learn.netdata.cloud/docs/netdata-agent/installation/docker) 需要只读主机文件系统、proc、sys 和主机 cgroup 视图，这些仍含敏感信息。仅限受信任 VPS，未授予 privileged、Docker socket、额外 capabilities 或宿主网络。每 5 秒采样，RAM 目标约一小时，重启丢失历史。上限 512 MiB，在 4 GiB 机器上用 `docker stats --no-stream` 实测，留意构建期间的余量和 OOM。卸载运行本目录的 `docker compose down`，在 Cloud 移除节点并撤销令牌。配置和节点状态卷保留。
