import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

const LOGO_URL = "https://efwfihirfxwncerdsemi.supabase.co/storage/v1/object/public/assets/logo.png";
const fmt = (n: number) => n.toLocaleString("en-US");
const daysDiff = (d: string) => Math.floor((Date.now() - new Date(d).getTime()) / 86400000);
// المتبقي فعلياً من الدفعة بعد أي سداد جزئي
const remOf = (p: any) => Number(p.amount) - Math.min(Number(p.paid_amount ?? 0), Number(p.amount));

const headMeta = `
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    @media only screen and (max-width:600px){
      .em-header{padding:20px 16px !important;}
      .em-body{padding:16px !important;}
      .em-title{font-size:18px !important;}
      .em-tbl td,.em-tbl th{padding:7px 8px !important;font-size:11px !important;}
    }
  </style>`;

const footerHtml = `
  <div style="margin:28px 0 0;border-top:1px solid #E6E8EC;padding-top:20px;text-align:center;">
    <img src="${LOGO_URL}" alt="شركة مدائن العقارية" style="height:40px;display:inline-block;margin-bottom:14px;">
    <p style="margin:0 0 10px;font-size:13px;font-weight:700;color:#273240;">فريق المبيعات</p>
    <p style="margin:0 0 4px;font-size:12px;color:#737B8B;">920016343 &nbsp;·&nbsp; 0539885590</p>
    <p style="margin:0;font-size:12px;color:#737B8B;">info@madain.sa &nbsp;·&nbsp; marketing@madain.sa</p>
  </div>`;

Deno.serve(async () => {
  const { data: { users } } = await supabase.auth.admin.listUsers();
  const notifEmail = users?.[0]?.user_metadata?.notification_email;
  if (!notifEmail) return new Response(JSON.stringify({ message: "No notification_email set" }), { status: 200 });

  const today = new Date().toISOString().split("T")[0];
  const { data: payments } = await supabase
    .from("payments")
    .select(`id, label, amount, paid_amount, due_date, contracts!inner(client_name, project_name, fields)`)
    .eq("paid", false).lt("due_date", today).order("due_date");

  if (!payments?.length) return new Response(JSON.stringify({ message: "No overdue payments" }), { status: 200 });

  const byProject: Record<string, any[]> = {};
  for (const p of payments) {
    const proj = (p.contracts as any)?.project_name ?? "غير محدد";
    (byProject[proj] ??= []).push(p);
  }

  let rows = "";
  for (const [project, items] of Object.entries(byProject)) {
    rows += `<tr><td colspan="4" style="background:#FDF6EF;padding:8px 16px;font-weight:700;color:#9A6640;font-size:13px;border-top:2px solid #E8A97C;">${project}</td></tr>`;
    for (const item of items) {
      const c = item.contracts as any;
      const unit = c?.fields?.unit_code ?? "—";
      const days = daysDiff(item.due_date);
      const partial = Number(item.paid_amount ?? 0) > 0;
      rows += `<tr>
        <td style="padding:10px 16px;border-bottom:1px solid #F0F0F0;font-size:13px;color:#273240;">${c?.client_name ?? "—"}</td>
        <td style="padding:10px 16px;border-bottom:1px solid #F0F0F0;font-size:12px;color:#737B8B;">${unit} · ${item.label}</td>
        <td style="padding:10px 16px;border-bottom:1px solid #F0F0F0;font-size:13px;font-weight:700;color:#273240;">${fmt(remOf(item))} ر.س${partial ? `<br><span style="font-size:10px;font-weight:600;color:#16A34A;">مسدد ${fmt(Number(item.paid_amount))} من ${fmt(item.amount)}</span>` : ""}</td>
        <td style="padding:10px 16px;border-bottom:1px solid #F0F0F0;font-size:12px;font-weight:600;color:#DC2626;">منذ ${days} يوم</td>
      </tr>`;
    }
  }

  const dateStr = new Date().toLocaleDateString("ar-SA", { weekday:"long", year:"numeric", month:"long", day:"numeric" });
  const html = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>${headMeta}</head>
<body style="margin:0;padding:0;background:#F7F8FB;font-family:'Segoe UI',Arial,sans-serif;direction:rtl;">
<div style="max-width:600px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
  <div class="em-header" style="background:linear-gradient(135deg,#CE8F64,#B87A4E);padding:28px 32px;">
    <p style="margin:0 0 4px;font-size:12px;color:rgba(255,255,255,0.75);">شركة مدائن العقارية</p>
    <h1 class="em-title" style="margin:0;font-size:22px;font-weight:800;color:#fff;">تقرير الدفعات المتأخرة</h1>
    <p style="margin:8px 0 0;font-size:13px;color:rgba(255,255,255,0.85);">${dateStr}</p>
  </div>
  <div class="em-body" style="padding:24px 32px;">
    <p style="color:#737B8B;font-size:14px;margin:0 0 20px;">تم رصد <strong style="color:#DC2626;">${payments.length} دفعة متأخرة</strong> حتى اليوم.</p>
    <table class="em-tbl" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #E6E8EC;border-radius:12px;overflow:hidden;">
      <thead><tr style="background:#F7F8FB;">
        <th style="padding:10px 16px;text-align:right;font-size:12px;color:#737B8B;">العميل</th>
        <th style="padding:10px 16px;text-align:right;font-size:12px;color:#737B8B;">الوحدة / الدفعة</th>
        <th style="padding:10px 16px;text-align:right;font-size:12px;color:#737B8B;">المتبقي</th>
        <th style="padding:10px 16px;text-align:right;font-size:12px;color:#737B8B;">التأخر</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${footerHtml}
  </div>
</div>
</body></html>`;

  const resendKey = Deno.env.get("resend_api_key") ?? Deno.env.get("RESEND_API_KEY") ?? "";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: "شركة مدائن العقارية <marketing@madain.sa>", to: notifEmail, subject: `تنبيه: ${payments.length} دفعة متأخرة — شركة مدائن العقارية`, html }),
  });
  const result = await res.json();
  return new Response(JSON.stringify({ sent: res.ok, count: payments.length, detail: result }), {
    headers: { "Content-Type": "application/json" }, status: 200
  });
});
