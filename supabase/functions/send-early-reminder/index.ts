import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

const REMINDER_LIMIT = 2;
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

function extractEmail(fields: Record<string,string>|null): string {
  if (!fields) return '';
  return fields['email']||fields['mail']||fields['الايميل']||fields['البريد']||fields['البريد_الالكتروني']||fields['client_email']||'';
}

function daysUntil(iso: string): number {
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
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

  const { payment_id, project_name } = await req.json();
  if (!payment_id || !project_name)
    return new Response(JSON.stringify({ error: 'payment_id و project_name مطلوبان' }), { status: 400, headers: corsHeaders });

  const { data: payment, error: pe } = await supabase
    .from('payments')
    .select('*, contracts(id, client_name, project_name, unit_price, fields)')
    .eq('id', payment_id)
    .single();

  if (pe || !payment)
    return new Response(JSON.stringify({ error: 'الدفعة غير موجودة' }), { status: 404, headers: corsHeaders });

  const currentCount: number = payment.reminder_count ?? 0;
  if (currentCount >= REMINDER_LIMIT)
    return new Response(JSON.stringify({ sent: false, limit_reached: true, reminder_count: currentCount }), { status: 200, headers: corsHeaders });

  const contract = (payment as any).contracts;
  const email = extractEmail(contract?.fields);
  if (!email)
    return new Response(JSON.stringify({ sent: false, error: 'لا يوجد إيميل للعميل' }), { status: 200, headers: corsHeaders });

  const unitCode: string = contract?.fields?.unit_code ?? '';
  const unitLabel = unitCode ? `الوحدة ${unitCode}` : '';

  const { data: allPayments } = await supabase
    .from('payments')
    .select('id, label, amount, paid_amount, due_date, paid, installment_number')
    .eq('contract_id', contract.id)
    .order('installment_number');

  const days = daysUntil(payment.due_date);
  const newCount = currentCount + 1;

  let headerGradient: string;
  let headerTitle: string;
  let accentColor: string;
  let highlightBg: string;
  let statusLabel: string;
  let bodyText: string;
  let contactNote: string;
  let subjectLabel: string;

  if (days < 0) {
    headerGradient = 'linear-gradient(135deg,#DC2626,#B91C1C)';
    headerTitle = 'تذكير بسداد الدفعة';
    accentColor = '#DC2626';
    highlightBg = '#FEF2F2';
    statusLabel = `متأخرة منذ ${Math.abs(days)} يوم`;
    bodyText = `نأمل أن تكونوا بخير وبصحة جيدة. نودّ التواصل معكم بخصوص دفعتكم في مشروع <strong>${project_name}</strong>، حيث لاحظنا أن موعد الاستحقاق قد مضى. نثق بحرصكم، ونرجو التواصل مع فريقنا لترتيب سداد المبلغ في أقرب وقت مناسب. وإن كنتم قد أتممتم السداد، فيُرجى اعتبار هذه الرسالة لاغية مع خالص الشكر.`;
    contactNote = 'فريقنا مستعد دائماً لمساعدتكم والإجابة على أي استفسار. يمكنكم التواصل عبر أي وسيلة مدرجة أدناه أو الرد على هذا البريد مباشرةً.';
    subjectLabel = `تذكير بسداد الدفعة — ${project_name}`;
  } else if (days <= 10) {
    headerGradient = 'linear-gradient(135deg,#D97706,#B45309)';
    headerTitle = 'اقتراب موعد الدفعة';
    accentColor = '#D97706';
    highlightBg = '#FFFBEB';
    statusLabel = days === 0 ? 'موعدها اليوم' : `موعدها بعد ${days} يوم`;
    bodyText = `نأمل أن تكونوا بخير وبصحة جيدة. نودّ إحاطتكم بأن موعد دفعتكم في مشروع <strong>${project_name}</strong> قد بات قريباً، ونتطلع إلى استمرار تعاونكم الكريم معنا. وإن كنتم قد تكرمتم بإتمام السداد، فيُرجى اعتبار هذه الرسالة لاغية مع خالص الشكر والتقدير.`;
    contactNote = 'إن كان لديكم أي استفسار أو كنتم بحاجة لأي مساعدة، فريقنا سعيد دائماً بالتواصل معكم عبر أي وسيلة مدرجة أدناه أو بالرد على هذا البريد.';
    subjectLabel = `اقتراب موعد دفعتكم — ${project_name}`;
  } else {
    headerGradient = 'linear-gradient(135deg,#CE8F64,#B87A4E)';
    headerTitle = 'تذكير بموعد الدفعة';
    accentColor = '#9A6640';
    highlightBg = '#FDF6EF';
    statusLabel = `موعدها بعد ${days} يوم`;
    bodyText = `نأمل أن تكونوا بخير وبصحة جيدة. نرسل إليكم هذا التذكير بموعد دفعتكم القادمة في مشروع <strong>${project_name}</strong>، تقديراً لوقتكم وحرصاً على سير الأمور بسلاسة لكلينا. وإن كنتم قد أتممتم السداد مسبقاً، فيُرجى اعتبار هذه الرسالة لاغية مع خالص الشكر والتقدير.`;
    contactNote = 'لا تترددوا في التواصل معنا لأي استفسار، فريقنا دائماً مستعد لخدمتكم عبر أي وسيلة مدرجة أدناه أو بالرد على هذا البريد.';
    subjectLabel = `تذكير بموعد دفعتكم — ${project_name}`;
  }

  // لو الدفعة المستهدفة مسدد منها جزء: توضيح المسدد والمتبقي
  const partialBox = isPartialP(payment) ? `
    <div style="background:${highlightBg};border:1px solid ${accentColor}33;border-radius:12px;padding:12px 16px;margin:0 0 20px;">
      <p style="margin:0;font-size:13px;color:#273240;line-height:1.8;">تم سداد <strong style="color:#16A34A;">${fmt(paidOf(payment))} ر.س</strong> من ${payment.label} (قيمتها ${fmt(payment.amount)} ر.س)، والمتبقي عليكم <strong style="color:${accentColor};">${fmt(remOf(payment))} ر.س</strong>.</p>
    </div>` : '';

  const today = new Date();
  const paymentsTableRows = (allPayments ?? []).map((p: any) => {
    const isTarget = p.id === payment_id;
    const overdueUnpaid = !p.paid && new Date(p.due_date) < today;
    if (p.paid) {
      return `<tr style="background:#F0FDF4;">
        <td style="padding:10px 14px;font-size:12px;color:#15803D;font-weight:600;border-bottom:1px solid #DCFCE7;">${p.label}</td>
        <td style="padding:10px 14px;font-size:12px;color:#15803D;border-bottom:1px solid #DCFCE7;">${fmtDate(p.due_date)}</td>
        <td style="padding:10px 14px;font-size:12px;font-weight:700;color:#15803D;text-align:left;border-bottom:1px solid #DCFCE7;">${fmt(p.amount)} ر.س</td>
        <td style="padding:10px 14px;font-size:11px;color:#16A34A;font-weight:700;text-align:center;border-bottom:1px solid #DCFCE7;">✓ مسددة</td>
      </tr>`;
    }
    if (isTarget) {
      return `<tr style="background:${highlightBg};border-right:3px solid ${accentColor};">
        <td style="padding:10px 14px;font-size:12px;color:${accentColor};font-weight:700;border-bottom:1px solid #E6E8EC;">${p.label}</td>
        <td style="padding:10px 14px;font-size:12px;color:${accentColor};font-weight:600;border-bottom:1px solid #E6E8EC;">${fmtDate(p.due_date)}</td>
        <td style="padding:10px 14px;font-size:13px;font-weight:800;color:${accentColor};text-align:left;border-bottom:1px solid #E6E8EC;">${amountHtml(p)}</td>
        <td style="padding:10px 14px;font-size:11px;color:${accentColor};font-weight:700;text-align:center;border-bottom:1px solid #E6E8EC;">► ${statusLabel}</td>
      </tr>`;
    }
    if (overdueUnpaid) {
      const overdueDays = Math.floor((today.getTime() - new Date(p.due_date).getTime()) / 86400000);
      return `<tr style="background:#FEF2F2;border-right:3px solid #FCA5A5;">
        <td style="padding:10px 14px;font-size:12px;color:#DC2626;font-weight:600;border-bottom:1px solid #FEE2E2;">${p.label}</td>
        <td style="padding:10px 14px;font-size:12px;color:#DC2626;border-bottom:1px solid #FEE2E2;">${fmtDate(p.due_date)}</td>
        <td style="padding:10px 14px;font-size:12px;font-weight:700;color:#DC2626;text-align:left;border-bottom:1px solid #FEE2E2;">${amountHtml(p)}</td>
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

  const html = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>${headMeta}</head>
<body style="margin:0;padding:0;background:#F7F8FB;font-family:'Segoe UI',Arial,sans-serif;direction:rtl;">
<div style="max-width:600px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
  <div class="em-header" style="background:${headerGradient};padding:24px 32px;">
    <p style="margin:0 0 4px;font-size:12px;color:rgba(255,255,255,0.75);">شركة مدائن العقارية</p>
    <h1 class="em-title" style="margin:0;font-size:20px;font-weight:800;color:#fff;">${headerTitle}</h1>
    <p style="margin:6px 0 0;font-size:13px;color:rgba(255,255,255,0.85);">${project_name}${unitLabel ? ' · ' + unitLabel : ''}</p>
  </div>
  <div class="em-body" style="padding:24px 32px;">
    <p style="font-size:14px;color:#273240;margin:0 0 6px;">عزيزي / <strong>${contract.client_name}</strong>${unitLabel ? ' &nbsp;·&nbsp; <span style="font-size:12px;color:#737B8B;">' + unitLabel + '</span>' : ''}</p>
    <p style="font-size:13px;color:#737B8B;line-height:1.8;margin:0 0 24px;">${bodyText}</p>
    ${partialBox}
    ${paymentsTable}
    <div style="background:#F7F8FB;border-radius:12px;padding:14px 16px;">
      <p style="margin:0;font-size:12px;color:#737B8B;line-height:1.7;">${contactNote}</p>
    </div>
    ${footerHtml}
  </div>
</div>
</body></html>`;

  const resendKey = Deno.env.get('resend_api_key') ?? Deno.env.get('RESEND_API_KEY') ?? '';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'شركة مدائن العقارية <marketing@madain.sa>',
      to: email, bcc: 'marketing@madain.sa', subject: subjectLabel, html,
    }),
  });
  const result = await res.json();
  if (!res.ok) return new Response(JSON.stringify({ sent: false, error: result }), { status: 200, headers: corsHeaders });
  const ts = new Date().toISOString();
  await supabase.from('payments').update({ last_reminded_at: ts, reminder_count: newCount }).eq('id', payment_id);
  await supabase.from('email_logs').insert([{ contract_id: contract.id, recipient: email, subject: subjectLabel, resend_id: result.id, status: 'sent' }]);
  return new Response(JSON.stringify({ sent: true, reminder_count: newCount, resend_id: result.id }), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200,
  });
});
