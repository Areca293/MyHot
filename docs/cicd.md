# 受控生产发布

1. main 已包含业务历史后开启分支保护，要求 PR、check 成功。限制 v* 标签创建者。Settings → Environments → production 只允许 main 运行，设置 Required reviewers 为指定维护者，禁用管理员绕过。若本人发起并审批，检查是否禁止自审，必要时改由第二人审批。确认 [GitHub 计划支持环境保护](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)，审批未生效前不要录入生产密钥。
2. 在安全机器执行 `ssh-keygen -t ed25519 -f ~/.ssh/myhot-deploy -C myhot-deploy`，为非交互部署单独保管无口令私钥，限制文件权限，切勿复用个人密钥。仅在受控部署账号的 authorized_keys 安装公钥，使用 restrict 禁用端口转发和终端。该账号需有仓库目录、Docker 和读取远端代码的权限，按高权限账号管理。用服务器控制台核对 SSH 主机公钥指纹，独立验证后才保存 known_hosts 行，非标准端口应使用带端口的主机格式。
3. 在 production 环境填 Secrets。PROD_SSH_HOST 为域名或 IPv4，PROD_SSH_PORT 为端口，PROD_SSH_USER 为部署账号，PROD_SSH_KEY 为完整私钥，PROD_SSH_KNOWN_HOSTS 为核验过的行，PROD_APP_DIR 为无空格的仓库绝对路径。Variable PROD_USE_HTTPS 填 true 或 false。
4. 首次按 [部署说明](deploy.md) 在服务器准备好已包含脚本的可信工作树、.env 和运行中的数据库。预演只读，先手工 `git fetch origin --tags`。在 Actions → Deploy → Run workflow 选择 main，ref 填 main 或已合入的版本标签，勾选 dry_run。比对校验任务输出的 SHA，确认无误再 Review deployments → Approve。检查迁移列表、空间与 HTTPS 模式，演练不证明备份或启动成功。
5. 正式发布重新发起并取消勾选，优先使用已审标签，重新核对 SHA。仅人工触发，发布串行。校验任务单独持有 [Actions 读取权限](https://docs.github.com/en/rest/actions/workflow-runs)，只接受属于 main、且该 SHA 在 main 的最近一次 Check 推送或手工运行已成功的版本。部署任务仅有 contents 读取权限，传递校验后的 SHA，严格验证 SSH 主机密钥。
6. 失败时仅输出容器状态和尾部错误的签名、状态或级别。上机查原始日志，核对已执行迁移和数据损失风险。先 `deploy/rollback.sh --dry-run`，再按 [回滚说明](deploy.md#使用标准化脚本发布与回滚) 处理。流水线不执行自动回滚。
