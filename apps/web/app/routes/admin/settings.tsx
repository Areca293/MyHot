import { useAdminT } from "../../features/admin/locale";
import { L, type Text } from "../../lib/i18n";
import { ADMIN, SITE } from "@aihot/site";
import { useRef, useState } from "react";
import type { Route } from "./+types/settings";
import type { AdminSettings } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { useAdminFormats } from "../../features/admin/format";
import { AdminPage, Button, Card, Empty, Input, ReasonDialog } from "../../features/admin/ui";
import { toast } from "../../features/admin/toast";

export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminSettings>(request, "/api/admin/settings");
}

export const meta: Route.MetaFunction = () => [{ title: `Settings · ${SITE.name} Admin` }];

const SERVICE_NAMES: Record<string, Text> = {
  fortytwo: "Fortytwo",
  openrouter: "OpenRouter",
  openrouter_paid: L("OpenRouter 付费兜底", "OpenRouter Paid"),
  gemini: "Google Gemini",
  cloudflare: "Cloudflare Workers AI",
  groq: "Groq",
  llm: L("直连 LLM", "Direct LLM"),
  "twitter-weir": "Weir (X)",
  "twitter-brightdata": "Bright Data (X)",
};

function QrSlot({ slot, label, src }: { slot: "wechatQr"; label: string; src: string | null }) {
  const tr = useAdminT();
  const { run, pending } = useAdminAction();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
      {src ? <img src={src} alt={label} className="size-28 shrink-0 rounded-card bg-white object-contain p-1.5 ring-1 ring-line" /> : <div className="flex size-28 shrink-0 items-center justify-center rounded-card bg-surface text-sm text-ink-4 ring-1 ring-line">{tr("未设置", "Not set")}</div>}
      <div className="min-w-0 flex-1">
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
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" busy={pending === `qr-${slot}`} onClick={() => input.current?.click()}>{tr("更换图片", "Replace image")}</Button>
          {src && <Button size="sm" tone="ghost" busy={pending === `qr-${slot}`}
            onClick={() => run("POST", "/api/admin/settings/contact-qr", { slot, image: null }, { label: `qr-${slot}`, success: tr("二维码已隐藏", "QR code hidden") })}>
            {tr("隐藏二维码", "Hide QR code")}
          </Button>}
        </div>
      </div>
    </div>
  );
}

function BudgetItem({ b }: { b: AdminSettings["budgets"][number] }) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const { run, pending } = useAdminAction();
  const [v, setV] = useState({ perMinute: b.per_minute, perHour: b.per_hour, perDay: b.per_day });
  const [open, setOpen] = useState(false);
  const changed = v.perMinute !== b.per_minute || v.perHour !== b.per_hour || v.perDay !== b.per_day;
  const label = SERVICE_NAMES[b.service] ? tr(SERVICE_NAMES[b.service]!) : b.service;
  const fields = [
    { key: "perMinute", label: tr("每分钟上限", "Per minute"), used: b.service === "fortytwo" ? null : b.used_minute },
    { key: "perHour", label: tr("每小时上限", "Per hour"), used: b.service === "fortytwo" ? null : b.used_hour },
    { key: "perDay", label: tr("每天上限", "Per day"), used: b.used_day },
  ] as const;
  return (
    <div className="border-b border-line/70 px-4 py-3.5 last:border-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-ui-body-sm font-medium text-ink">{label}</div>
          <div className="font-mono text-ui-caption-md text-ink-4 [overflow-wrap:anywhere]">{b.service}{b.note ? ` · ${b.note}` : ""}</div>
        </div>
        <Button size="sm" tone="primary" disabled={!changed} onClick={() => setOpen(true)}>{tr("保存", "Save")}</Button>
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {fields.map((field) => (
          <label key={field.key} className="block min-w-0">
            <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-ui-caption text-ink-3">
              <span>{field.label}</span>
              {field.used !== null && <span className="num">{tr("已用", "Used")} {num(field.used)}</span>}
            </div>
            <Input
              type="number"
              min={0}
              className="num text-right"
              value={v[field.key]}
              onChange={(e) => setV({ ...v, [field.key]: Number(e.target.value) })}
            />
          </label>
        ))}
      </div>
      <ReasonDialog
        open={open}
        title={tr(`调整 ${label} 的请求上限`, `Change request limits for ${label}`)}
        description={tr(`上限是付费请求的熔断：超过后请求暂停并按窗口重试。填 0 表示立即停用这个服务。${ADMIN?.budgetNote ?? ""}`, `Paid requests pause at these limits until the next window. Set a limit to 0 to disable the service. ${ADMIN?.budgetNote ?? ""}`)}
        confirmLabel={tr("保存", "Save")}
        busy={pending === "budget"}
        onClose={() => setOpen(false)}
        onSubmit={async (reason) => (await run("PUT", `/api/admin/budgets/${encodeURIComponent(b.service)}`, { ...v, reason }, { label: "budget", success: tr("上限已更新", "Limit updated") })) !== null}
      />
    </div>
  );
}

export default function SettingsAdmin({ loaderData: s }: Route.ComponentProps) {
  const tr = useAdminT();
  const { run, pending } = useAdminAction();
  return (
    <AdminPage title={tr("设置", "Settings")} subtitle={tr("不改代码即可替换的运营设置。每次修改都写入审计记录。", "Manage operational settings. Changes are audited.")}>
      <Card title={tr("关于页二维码", "About page QR code")}>
        <QrSlot slot="wechatQr" label={tr("微信公众号二维码", "WeChat QR code")} src={s.contact.wechatQr} />
      </Card>
      <Card
        className="mt-5"
        title={tr("付费请求上限", "Paid request limits")}
        right={
          <Button
            size="sm"
            tone="accent"
            busy={pending === "sync-env"}
            onClick={() => void run("POST", "/api/admin/budgets/sync-env", {}, { label: "sync-env", success: tr("已按 .env 同步上限", "Synced limits from .env") })}
          >
            {tr("按 .env 同步", "Sync from .env")}
          </Button>
        }
        pad={false}
      >
        <p className="border-b border-line/70 px-4 py-2.5 text-ui-caption text-ink-3">
          {tr("按当前 .env 已配置的供应商自动同步每分钟、每小时、每天上限；手动保存后会保留覆盖值，随时可点击“按 .env 同步”恢复。", "Limits sync automatically from your configured .env providers. Manual overrides stay intact until you click Sync from .env.")}
        </p>
        {s.budgets.length ? (
          <div>{s.budgets.map((b) => <BudgetItem key={`${b.service}-${b.updated_at}`} b={b} />)}</div>
        ) : (
          <Empty>{tr("当前 .env 未配置任何供应商。", "No providers are configured in .env.")}</Empty>
        )}
      </Card>
    </AdminPage>
  );
}
