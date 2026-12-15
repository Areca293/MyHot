import { useAdminT } from "../../features/admin/locale";
import { ADMIN, SITE } from "@aihot/site";
import { useRef, useState } from "react";
import type { Route } from "./+types/settings";
import type { AdminSettings } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { useAdminTime, useAdminFormats } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, DataTable, Input, ReasonDialog } from "../../features/admin/ui";
import { toast } from "../../features/admin/toast";


export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminSettings>(request, "/api/admin/settings");
}

export const meta: Route.MetaFunction = () => [{ title: `Settings · ${SITE.name} Admin` }];

function QrSlot({ slot, label, src }: { slot: "wechatQr" | "feishuQr"; label: string; src: string | null }) {
  const tr = useAdminT();
  const { run, pending } = useAdminAction();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex items-center gap-4">
      {src ? <img src={src} alt={label} className="size-28 rounded-card bg-white object-contain p-1.5 ring-1 ring-line" /> : <div className="flex size-28 shrink-0 items-center justify-center rounded-card bg-surface text-sm text-ink-4 ring-1 ring-line">{tr("未设置", "Not set")}</div>}
      <div>
        <div className="text-ui-body-sm font-medium text-ink">{label}</div>
        <div className="mt-0.5 break-all font-mono text-ui-caption-md text-ink-4">{src}</div>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            if (file.size > 2 * 1024 * 1024) return toast(tr("图片最大 2MB", "Images must be at most 2 MB"), "error");
            const image = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = reject;
              reader.readAsDataURL(file);
            });
            await run("POST", "/api/admin/settings/contact-qr", { slot, image }, { label: `qr-${slot}`, success: tr(`${label}已更换，关于页 5 分钟内更新`, `${label} updated. The About page refreshes within 5 minutes.`) });
          }}
        />
        <Button className="mt-2" size="sm" busy={pending === `qr-${slot}`} onClick={() => input.current?.click()}>{tr("更换图片", "Replace image")}</Button>
        {src && <Button className="ml-1 mt-2" size="sm" tone="ghost" busy={pending === `qr-${slot}`}
          onClick={() => run("POST", "/api/admin/settings/contact-qr", { slot, image: null }, { label: `qr-${slot}`, success: tr("二维码已隐藏", "QR code hidden") })}>
          {tr("隐藏二维码", "Hide QR code")}
        </Button>}
      </div>
    </div>
  );
}

function BudgetRow({ b }: { b: AdminSettings["budgets"][number] }) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const { run, pending } = useAdminAction();
  const [v, setV] = useState({ perMinute: b.per_minute, perHour: b.per_hour, perDay: b.per_day });
  const [open, setOpen] = useState(false);
  const changed = v.perMinute !== b.per_minute || v.perHour !== b.per_hour || v.perDay !== b.per_day;
  return (
    <tr className="border-b border-line/70 last:border-0">
      <td className="px-3 py-2 font-mono text-ui-caption-lg">{b.service}</td>
      {(["perMinute", "perHour", "perDay"] as const).map((k) => (
        <td key={k} className="px-3 py-2">
          <Input type="number" min={0} className="!w-24 !py-1 text-right" value={v[k]} onChange={(e) => setV({ ...v, [k]: Number(e.target.value) })} />
        </td>
      ))}
      <td className="num px-3 py-2 text-right text-ink-3">{num(b.used_hour)} / {num(b.used_day)}</td>
      <td className="px-3 py-2 text-right">
        <Button size="sm" tone="primary" disabled={!changed} onClick={() => setOpen(true)}>{tr("保存", "Save")}</Button>
        <ReasonDialog
          open={open}
          title={tr(`调整 ${b.service} 的请求上限`, `Change request limits for ${b.service}`)}
          description={tr(`上限是付费请求的熔断：超过后请求暂停并按窗口重试。填 0 表示立即停用这个服务。${ADMIN?.budgetNote ?? ""}`, `Paid requests pause at these limits until the next window. Set a limit to 0 to disable the service. ${ADMIN?.budgetNote ?? ""}`)}
          confirmLabel={tr("保存", "Save")}
          busy={pending === "budget"}
          onClose={() => setOpen(false)}
          onSubmit={async (reason) => (await run("PUT", `/api/admin/budgets/${encodeURIComponent(b.service)}`, { ...v, reason }, { label: "budget", success: tr("上限已更新", "Limit updated") })) !== null}
        />
      </td>
    </tr>
  );
}

function TargetToggle({ t }: { t: AdminSettings["targets"][number] }) {
  const tr = useAdminT();
  const { run, pending } = useAdminAction();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" tone={t.enabled ? "danger" : "primary"} onClick={() => setOpen(true)}>{t.enabled ? tr("停用", "Disable") : tr("启用", "Enable")}</Button>
      <ReasonDialog
        open={open}
        title={tr(`${t.enabled ? tr("停用", "Disable") : tr("启用", "Enable")}：${t.note ?? t.key}`, `${t.enabled ? tr("停用", "Disable") : tr("启用", "Enable")}: ${t.note ?? t.key}`)}
        description={t.enabled ? tr("停用后新的推送不再发往这个群。", "New notifications will stop going to this destination.") : tr("启用时间会被记录：启用之前的内容不会补推。开发与彩排环境即使启用也不会真的发出。", "Enabling starts delivery from now. Development and rehearsal environments suppress outgoing deliveries.")}
        danger={t.enabled}
        confirmLabel={t.enabled ? tr("停用", "Disable") : tr("启用", "Enable")}
        busy={pending === "target"}
        onClose={() => setOpen(false)}
        onSubmit={async (reason) => (await run("POST", `/api/admin/notify-targets/${encodeURIComponent(t.key)}`, { enabled: !t.enabled, reason }, { label: "target", success: tr("已更新", "Updated") })) !== null}
      />
    </>
  );
}

export default function SettingsAdmin({ loaderData: s }: Route.ComponentProps) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const stamp = useAdminTime();
  return (
    <AdminPage title={tr("设置", "Settings")} subtitle={tr("不改代码即可替换的运营设置。每次修改都写入审计记录。", "Manage operational settings. Changes are audited.")}>
      <div className="grid gap-5 xl:grid-cols-2">
        <Card title={tr("关于页二维码", "About page QR codes")}>
          <div className="space-y-5">
            <QrSlot slot="wechatQr" label={tr("微信公众号二维码", "WeChat QR code")} src={s.contact.wechatQr} />
            <QrSlot slot="feishuQr" label={tr("飞书群二维码", "Feishu group QR code")} src={s.contact.feishuQr} />
          </div>
        </Card>
        <Card title={tr("通知目的地", "Notification destinations")} pad={false}>
          <DataTable
            rows={s.targets}
            rowKey={(t) => t.key}
            columns={[
              { key: "k", label: tr("目的地", "Destination"), render: (t) => <div><div className="font-medium text-ink">{t.note ?? t.key}</div><div className="font-mono text-ui-caption-md text-ink-4">{t.key} · {t.config_ref}</div></div> },
              { key: "e", label: tr("状态", "Status"), render: (t) => (t.enabled ? <Badge tone="ok">{tr("启用于", "Enabled")} {stamp(t.enabled_at)}</Badge> : <Badge>{tr("停用", "Disabled")}</Badge>) },
              { key: "d", label: tr("7 天投递", "7-day deliveries"), align: "right", render: (t) => num(t.deliveries_7d) },
              { key: "a", label: "", align: "right", render: (t) => <TargetToggle t={t} /> },
            ]}
          />
        </Card>
      </div>
      <Card className="mt-5" title={tr("付费请求上限", "Paid request limits")} right={<span>{tr("已用：近 1 小时 / 近 24 小时", "Usage in the last hour / 24 hours")}</span>} pad={false}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-ui-label">
            <thead>
              <tr className="border-b border-line text-left text-ui-caption text-ink-3">
                <th className="px-3 py-2 font-medium">{tr("服务", "Service")}</th>
                <th className="px-3 py-2 font-medium">{tr("每分钟", "Per minute")}</th>
                <th className="px-3 py-2 font-medium">{tr("每小时", "Per hour")}</th>
                <th className="px-3 py-2 font-medium">{tr("每天", "Per day")}</th>
                <th className="px-3 py-2 text-right font-medium">{tr("已用", "Used")}</th>
                <th />
              </tr>
            </thead>
            <tbody>{s.budgets.map((b) => <BudgetRow key={`${b.service}-${b.updated_at}`} b={b} />)}</tbody>
          </table>
        </div>
      </Card>
    </AdminPage>
  );
}
