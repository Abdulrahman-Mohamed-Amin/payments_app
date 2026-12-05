import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

const LOGO_URL = "https://efwfihirfxwncerdsemi.supabase.co/storage/v1/object/public/assets/logo.png";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const fmt = (n: number) => n.toLocaleString("en-US");
const fmtDate = (iso: string) => { const [y,m,d] = iso.split('-'); return `${d}/${m}/${y}`; };

// الدفعات الجزئية: المسدد / المتبقي من كل دفعة
const paidOf = (p: any) => p.paid ? Number(p.amount) : Math.min(Number(p.paid_amount ?? 0), Number(p.amount));
const remOf = (p: any) => Number(p.amount) - paidOf(p);
const isPartialP = (p: any) => !p.paid && paidOf(p) > 0;
// المبلغ المعروض لدفعة غير مسددة: المتبقي، مع سطر يوضح المسدد منها لو جزئية
const amountHtml = (p: any) => isPartialP(p)
  ? `${fmt(remOf(p))} ر.س<br><span style="font-size:10px;font-weight:600;color:#16A34A;">سُدِّد ${fmt(paidOf(p))} من ${fmt(p.amount)}</span>`
  : `${fmt(p.amount)} ر.س`;

function extractEmail(fields: Record<string, string> | null): string {
  if (!fields) return '';
  return fields['email'] || fields['mail'] || fields['الايميل'] || fields['البريد'] || fields['البريد_الالكتروني'] || fields['client_email'] || '';
}

const headMeta = `
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    @media only screen and (max-width:600px){
      .em-header{padding:20px 16px !important;}
      .em-body{padding:16px !important;}
      .em-title{font-size:17px !important;}
      .em-tbl td,.em-tbl th{padding:7px 8px !important;font-size:10px !important;}
      .em-sum td{display:block !important;width:100% !important;padding:4px 0 !important;}
    }
  </style>`;

const footerHtml = `
  <div style="margin:28px 0 0;border-top:1px solid #E6E8EC;padding-top:20px;text-align:center;">
    <img src="${LOGO_URL}" alt="شركة مدائن العقارية" style="height:40px;display:inline-block;margin-bottom:14px;">
    <p style="margin:0 0 10px;font-size:13px;font-weight:700;color:#273240;">فريق المبيعات</p>
    <p style="margin:0 0 4px;font-size:12px;color:#737B8B;">920016343 &nbsp;·&nbsp; 0539885590</p>
    <p style="margin:0;font-size:12px;color:#737B8B;">info@madain.sa &nbsp;·&nbsp; marketing@madain.sa</p>
  </div>`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  // preview: true → يرجّع الإيميل (المستلم + العنوان + HTML) للمعاينة بدون إرسال
  const { contract_id, preview } = await req.json();
  if (!contract_id)
    return new Response(JSON.stringify({ error: 'contract_id مطلوب' }), { status: 400, headers: corsHeaders });

  const { data: contract, error: ce } = await supabase
    .from('contracts')
    .select('id, client_name, project_name, unit_price, fields, payments(*)')
    .eq('id', contract_id)
    .single();

  if (ce || !contract)
    return new Response(JSON.stringify({ error: 'العميل غير موجود' }), { status: 404, headers: corsHeaders });

  const email = extractEmail(contract.fields as any);
  if (!email)
    return new Response(JSON.stringify({ sent: false, error: 'لا يوجد إيميل للعميل' }), { status: 200, headers: corsHeaders });

  const unitCode: string = (contract.fields as any)?.unit_code ?? '';
  const unitLabel = unitCode ? `الوحدة ${unitCode}` : '';
  const projectName = contract.project_name;

  const payments = (contract.payments as any[]).sort((a: any, b: any) => a.installment_number - b.installment_number);
  const now = new Date();

  // إجمالي المسدد يشمل المبالغ المسددة جزئياً
  const paidTotal = payments.reduce((s: number, p: any) => s + paidOf(p), 0);
  const remaining = contract.unit_price - paidTotal;
  const paidCount = payments.filter((p: any) => p.paid).length;
  const partialCount = payments.filter((p: any) => isPartialP(p)).length;

  // جدول الدفعات — نفس أنماط الألوان المستخدمة في رسائل التذكير (مسددة / متأخرة / قادمة)
  const paymentsTableRows = payments.map((p: any) => {
    const isOverdue = !p.paid && new Date(p.due_date) < now;

    if (p.paid) {
      return `<tr style="background:#F0FDF4;">
        <td style="padding:10px 14px;font-size:12px;color:#15803D;font-weight:600;border-bottom:1px solid #DCFCE7;">${p.label}</td>
        <td style="padding:10px 14px;font-size:12px;color:#15803D;border-bottom:1px solid #DCFCE7;">${fmtDate(p.due_date)}</td>
        <td style="padding:10px 14px;font-size:12px;font-weight:700;color:#15803D;text-align:left;border-bottom:1px solid #DCFCE7;">${fmt(p.amount)} ر.س</td>
        <td style="padding:10px 14px;font-size:11px;color:#16A34A;font-weight:700;text-align:center;border-bottom:1px solid #DCFCE7;">✓ مسددة</td>
      </tr>`;
    }
    if (isOverdue) {
      const overdueDays = Math.floor((now.getTime() - new Date(p.due_date).getTime()) / 86400000);
      return `<tr style="background:#FEF2F2;border-right:3px solid #FCA5A5;">
        <td style="padding:10px 14px;font-size:12px;color:#DC2626;font-weight:700;border-bottom:1px solid #FEE2E2;">${p.label}</td>
        <td style="padding:10px 14px;font-size:12px;color:#DC2626;border-bottom:1px solid #FEE2E2;">${fmtDate(p.due_date)}</td>
        <td style="padding:10px 14px;font-size:12px;font-weight:800;color:#DC2626;text-align:left;border-bottom:1px solid #FEE2E2;">${amountHtml(p)}</td>
        <td style="padding:10px 14px;font-size:11px;color:#DC2626;font-weight:600;text-align:center;border-bottom:1px solid #FEE2E2;">⚠ متأخرة ${overdueDays} ي</td>
      </tr>`;
    }
    return `<tr>
      <td style="padding:10px 14px;font-size:12px;color:#737B8B;border-bottom:1px solid #F0F0F0;">${p.label}</td>
      <td style="padding:10px 14px;font-size:12px;color:#737B8B;border-bottom:1px solid #F0F0F0;">${fmtDate(p.due_date)}</td>
      <td style="padding:10px 14px;font-size:12px;font-weight:600;color:#273240;text-align:left;border-bottom:1px solid #F0F0F0;">${amountHtml(p)}</td>
      <td style="padding:10px 14px;font-size:11px;color:#9AA1AE;text-align:center;border-bottom:1px solid #F0F0F0;">${isPartialP(p) ? 'جزئية' : '—'}</td>
    </tr>`;
  }).join('');

  const paymentsTable = `
    <p style="font-size:12px;font-weight:700;color:#273240;margin:0 0 8px;">جدول الدفعات</p>
    <table class="em-tbl" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #E6E8EC;border-radius:12px;overflow:hidden;margin-bottom:24px;">
      <thead><tr style="background:#F7F8FB;">
        <th style="padding:8px 14px;text-align:right;font-size:11px;color:#737B8B;font-weight:600;">الدفعة</th>
        <th style="padding:8px 14px;text-align:right;font-size:11px;color:#737B8B;font-weight:600;">التاريخ</th>
        <th style="padding:8px 14px;text-align:left;font-size:11px;color:#737B8B;font-weight:600;">المبلغ</th>
        <th style="padding:8px 14px;text-align:center;font-size:11px;color:#737B8B;font-weight:600;">الحالة</th>
      </tr></thead>
      <tbody>${paymentsTableRows}</tbody>
    </table>`;

  const summaryHtml = `
    <table class="em-sum" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px;">
      <tr>
        <td width="33%" style="padding:4px;">
          <div style="background:#F7F8FB;border:1px solid #E6E8EC;border-radius:12px;padding:14px;text-align:center;">
            <p style="margin:0 0 4px;font-size:11px;color:#737B8B;">قيمة الوحدة</p>
            <p style="margin:0;font-size:15px;font-weight:800;color:#273240;">${fmt(contract.unit_price)} <span style="font-size:11px;font-weight:600;">ر.س</span></p>
          </div>
        </td>
        <td width="33%" style="padding:4px;">
          <div style="background:#ECFDF5;border:1px solid #BBF7D0;border-radius:12px;padding:14px;text-align:center;">
            <p style="margin:0 0 4px;font-size:11px;color:#15803D;">إجمالي المسدد</p>
            <p style="margin:0;font-size:15px;font-weight:800;color:#15803D;">${fmt(paidTotal)} <span style="font-size:11px;font-weight:600;">ر.س</span></p>
          </div>
        </td>
        <td width="33%" style="padding:4px;">
          <div style="background:${remaining > 0 ? '#FEF2F2' : '#ECFDF5'};border:1px solid ${remaining > 0 ? '#FCA5A5' : '#BBF7D0'};border-radius:12px;padding:14px;text-align:center;">
            <p style="margin:0 0 4px;font-size:11px;color:${remaining > 0 ? '#DC2626' : '#15803D'};">المبلغ المتبقي</p>
            <p style="margin:0;font-size:15px;font-weight:800;color:${remaining > 0 ? '#DC2626' : '#15803D'};">${fmt(remaining)} <span style="font-size:11px;font-weight:600;">ر.س</span></p>
          </div>
        </td>
      </tr>
    </table>
    <p style="margin:0 0 24px;font-size:12px;color:#9AA1AE;text-align:center;">تم سداد ${paidCount} من أصل ${payments.length} دفعة${partialCount ? ` · ${partialCount} دفعة مسددة جزئياً` : ''}</p>`;

  const subject = `كشف حساب — ${projectName}`;

  const html = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>${headMeta}</head>
<body style="margin:0;padding:0;background:#F7F8FB;font-family:'Segoe UI',Arial,sans-serif;direction:rtl;">
<div style="max-width:600px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
  <div class="em-header" style="background:linear-gradient(135deg,#273240,#3B4757);padding:24px 32px;">
    <p style="margin:0 0 4px;font-size:12px;color:rgba(255,255,255,0.75);">شركة مدائن العقارية</p>
    <h1 class="em-title" style="margin:0;font-size:20px;font-weight:800;color:#fff;">كشف حساب</h1>
    <p style="margin:6px 0 0;font-size:13px;color:rgba(255,255,255,0.85);">${projectName}${unitLabel ? ' · ' + unitLabel : ''}</p>
  </div>
  <div class="em-body" style="padding:24px 32px;">
    <p style="font-size:14px;color:#273240;margin:0 0 6px;">عزيزي / <strong>${contract.client_name}</strong>${unitLabel ? ' &nbsp;·&nbsp; <span style="font-size:12px;color:#737B8B;">' + unitLabel + '</span>' : ''}</p>
    <p style="font-size:13px;color:#737B8B;line-height:1.8;margin:0 0 24px;">نأمل أن تكونوا بخير وبصحة جيدة. نُرفق لكم فيما يلي كشف حساب مُحدَّث يوضح المبالغ المسددة والمتبقية على وحدتكم في مشروع <strong>${projectName}</strong>، مع التفاصيل الكاملة لكل دفعة. لأي استفسار بخصوص كشف الحساب يسعدنا تواصلكم معنا.</p>
    ${summaryHtml}
    ${paymentsTable}
    <div style="background:#F7F8FB;border-radius:12px;padding:14px 16px;">
      <p style="margin:0;font-size:12px;color:#737B8B;line-height:1.7;">فريقنا مستعد دائماً لمساعدتكم والإجابة على أي استفسار بخصوص كشف الحساب. يمكنكم التواصل عبر أي وسيلة مدرجة أدناه أو الرد على هذا البريد مباشرةً.</p>
    </div>
    ${footerHtml}
  </div>
</div>
</body></html>`;

  if (preview) {
    return new Response(JSON.stringify({ preview: true, to: email, subject, html }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200,
    });
  }

  const resendKey = Deno.env.get('resend_api_key') ?? Deno.env.get('RESEND_API_KEY') ?? '';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'شركة مدائن العقارية <marketing@madain.sa>',
      to: email, bcc: 'marketing@madain.sa', subject, html,
    }),
  });
  const result = await res.json();
  if (!res.ok) {
    await supabase.from('email_logs').insert([{ contract_id: contract.id, recipient: email, subject, status: 'failed' }]);
    return new Response(JSON.stringify({ sent: false, error: result }), { status: 200, headers: corsHeaders });
  }
  await supabase.from('email_logs').insert([{ contract_id: contract.id, recipient: email, subject, resend_id: result.id, status: 'sent' }]);
  return new Response(JSON.stringify({ sent: true, resend_id: result.id }), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200,
  });
});
