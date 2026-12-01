import { Injectable } from '@angular/core';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

const SUPABASE_URL = 'https://efwfihirfxwncerdsemi.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVmd2ZpaGlyZnh3bmNlcmRzZW1pIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODI4MDA3OTIsImV4cCI6MjA5ODM3Njc5Mn0.MfPy2BQb_zJYHB9Dw1WdzpKIcmFnGkmZ7HVRc0diKMo';

export interface ContractRow {
  id: string;
  project_name: string;
  client_name: string;
  unit_price: number;
  first_payment: number;
  contract_date: string;
  fields: Record<string, string>;
  created_at: string;
}

export interface PaymentRow {
  id: string;
  contract_id: string;
  installment_number: number;
  label: string;
  amount: number;
  due_date: string;
  paid: boolean;
  paid_at: string | null;
  contacted: boolean;
  contacted_at: string | null;
  last_reminded_at: string | null;
  reminder_count: number;
  /** ما دفعه العميل جزئياً من الدفعة (قبل اكتمالها) */
  paid_amount: number;
}

export interface ContractWithPayments extends ContractRow {
  payments: PaymentRow[];
}

export interface PaymentNote {
  id: string;
  payment_id: string;
  body: string;
  created_at: string;
  updated_at: string | null;
}

export interface PaymentReceipt {
  id: string;
  payment_id: string;
  /** المبلغ المستلم — سالب عند تصحيح الإجمالي بالنقص */
  amount: number;
  kind: 'receipt' | 'correction';
  created_at: string;
}

const INSTALL_LABELS = [
  'الدفعة الأولى', 'الدفعة الثانية', 'الدفعة الثالثة',
  'الدفعة الرابعة', 'الدفعة الخامسة', 'الدفعة السادسة',
];

@Injectable({ providedIn: 'root' })
export class SupabaseService {
  private db: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY);

  getClient(): SupabaseClient { return this.db; }

  /** Load all projects ordered by creation */
  async loadProjects(): Promise<{ id: string; name: string }[]> {
    const { data } = await this.db.from('projects').select('id, name').order('created_at');
    return data ?? [];
  }

  /** Create a new project — returns false if name already exists */
  async saveProject(name: string): Promise<boolean> {
    const { error } = await this.db.from('projects').insert({ name });
    return !error;
  }

  /** Rename a project — updates both the projects table and all its contracts */
  async renameProject(oldName: string, newName: string): Promise<boolean> {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === oldName) return false;
    const { error: pe } = await this.db.from('projects').update({ name: trimmed }).eq('name', oldName);
    if (pe) return false;
    const { error: ce } = await this.db.from('contracts').update({ project_name: trimmed }).eq('project_name', oldName);
    return !ce;
  }

  /** Delete a project and all its contracts/payments */
  async deleteProject(id: string): Promise<boolean> {
    const { data: proj } = await this.db.from('projects').select('name').eq('id', id).single();
    if (!proj) return false;
    // contracts → payments cascade in DB
    await this.db.from('contracts').delete().eq('project_name', proj.name);
    const { error } = await this.db.from('projects').delete().eq('id', id);
    return !error;
  }

  /** Check for a duplicate client within a project. Unit code is the real source of
   *  truth for uniqueness (a physical unit can only be sold/contracted once) — so when
   *  a unit code is given, only IT is checked, and a matching name under a *different*
   *  unit code is allowed through (a client can legitimately buy more than one unit in
   *  the same project). Name is checked only as a fallback when no unit code is given
   *  at all, since that's the only signal left to catch an accidental re-entry.
   *  Returns 'unit' | 'name' | null */
  async checkDuplicate(projectName: string, clientName: string, unitCode: string): Promise<'name' | 'unit' | null> {
    if (unitCode.trim()) {
      const { data: byUnit } = await this.db.from('contracts')
        .select('id')
        .eq('project_name', projectName)
        .filter('fields->>unit_code', 'ilike', unitCode.trim())
        .limit(1);
      return byUnit?.length ? 'unit' : null;
    }

    if (clientName.trim()) {
      const { data: byName } = await this.db.from('contracts')
        .select('id')
        .eq('project_name', projectName)
        .ilike('client_name', clientName.trim())
        .limit(1);
      if (byName?.length) return 'name';
    }

    return null;
  }

  /** Save a new contract + auto-create its 6 payment rows */
  async saveContract(data: {
    projectName: string;
    clientName: string;
    unitPrice: number;
    firstPayment: number;
    contractDate: string;
    fields: Record<string, string>;
    installments: { amount: number; dueDate: string; paid?: boolean }[];
  }): Promise<{ contractId: string } | { error: string }> {
    const { data: contract, error: ce } = await this.db
      .from('contracts')
      .insert({
        project_name: data.projectName,
        client_name: data.clientName,
        unit_price: data.unitPrice,
        first_payment: data.firstPayment,
        contract_date: data.contractDate,
        fields: data.fields,
      })
      .select('id')
      .single();

    if (ce || !contract) return { error: ce?.message ?? 'خطأ في حفظ العقد' };

    const now = new Date().toISOString();
    const paymentRows = data.installments.map((inst, i) => {
      const paid = inst.paid ?? (i === 0);
      return {
        contract_id: contract.id,
        installment_number: i + 1,
        label: INSTALL_LABELS[i],
        amount: inst.amount,
        due_date: inst.dueDate,
        paid,
        paid_at: paid ? now : null,
      };
    });

    const { error: pe } = await this.db.from('payments').insert(paymentRows);    if (pe) return { error: pe.message };

    return { contractId: contract.id };
  }

  /** Load all contracts with their payments */
  async loadContracts(): Promise<ContractWithPayments[]> {
    const { data, error } = await this.db
      .from('contracts')
      .select('*, payments(*)')
      .order('created_at', { ascending: false });

    if (error || !data) return [];
    return data.map((c: any) => ({
      ...c,
      payments: (c.payments as PaymentRow[]).sort(
        (a, b) => a.installment_number - b.installment_number
      ),
    }));
  }

  /** Load a single contract with its payments */
  async loadContract(id: string): Promise<ContractWithPayments | null> {
    const { data, error } = await this.db
      .from('contracts')
      .select('*, payments(*)')
      .eq('id', id)
      .maybeSingle();
    if (error || !data) return null;
    return {
      ...data,
      payments: (data.payments as PaymentRow[]).sort((a, b) => a.installment_number - b.installment_number),
    };
  }

  /** Record how much of an installment the client has paid so far. Reaching the full
   *  amount marks the installment as paid. */
  async setPaidAmount(p: PaymentRow, paidAmount: number): Promise<Partial<PaymentRow> | null> {
    const full = paidAmount >= p.amount;
    const updates: Partial<PaymentRow> = {
      paid_amount: Math.min(paidAmount, p.amount),
      paid: full,
      paid_at: full ? (p.paid_at ?? new Date().toISOString()) : null,
    };
    const { error } = await this.db.from('payments').update(updates).eq('id', p.id);
    return error ? null : updates;
  }

  // ── Payment receipts (سجل المبالغ المستلمة) ─────────────────────────────────
  async loadPaymentReceipts(paymentIds: string[]): Promise<PaymentReceipt[] | null> {
    if (!paymentIds.length) return [];
    const { data, error } = await this.db
      .from('payment_receipts')
      .select('*')
      .in('payment_id', paymentIds)
      .order('created_at', { ascending: true });
    return error ? null : (data as PaymentReceipt[]);
  }

  async addPaymentReceipt(paymentId: string, amount: number, kind: PaymentReceipt['kind']): Promise<PaymentReceipt | null> {
    const { data, error } = await this.db
      .from('payment_receipts')
      .insert({ payment_id: paymentId, amount, kind })
      .select('*')
      .single();
    return error ? null : (data as PaymentReceipt);
  }

  async deletePaymentReceipt(id: string): Promise<boolean> {
    const { error } = await this.db.from('payment_receipts').delete().eq('id', id);
    return !error;
  }

  // ── Payment notes ───────────────────────────────────────────────────────────
  async loadPaymentNotes(paymentIds: string[]): Promise<PaymentNote[] | null> {
    if (!paymentIds.length) return [];
    const { data, error } = await this.db
      .from('payment_notes')
      .select('*')
      .in('payment_id', paymentIds)
      .order('created_at', { ascending: false });
    return error ? null : (data as PaymentNote[]);
  }

  async addPaymentNote(paymentId: string, body: string): Promise<PaymentNote | null> {
    const { data, error } = await this.db
      .from('payment_notes')
      .insert({ payment_id: paymentId, body })
      .select('*')
      .single();
    return error ? null : (data as PaymentNote);
  }

  async updatePaymentNote(id: string, body: string): Promise<PaymentNote | null> {
    const { data, error } = await this.db
      .from('payment_notes')
      .update({ body, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    return error ? null : (data as PaymentNote);
  }

  async deletePaymentNote(id: string): Promise<boolean> {
    const { error } = await this.db.from('payment_notes').delete().eq('id', id);
    return !error;
  }

  /** Toggle paid status of a single payment */
  async togglePayment(id: string, currentPaid: boolean): Promise<boolean> {
    const { error } = await this.db
      .from('payments')
      .update({ paid: !currentPaid, paid_at: !currentPaid ? new Date().toISOString() : null })
      .eq('id', id);
    return !error;
  }

  /** Toggle contacted status of a single payment */
  async toggleContacted(id: string, current: boolean): Promise<boolean> {
    const { error } = await this.db
      .from('payments')
      .update({ contacted: !current, contacted_at: !current ? new Date().toISOString() : null })
      .eq('id', id);
    return !error;
  }

  /** Checks whether a contract with the exact same client name AND unit code already
   *  exists in the project — a true duplicate re-import, as opposed to checkDuplicate()
   *  which matches on unit code alone (or name alone) to support legitimate corrections
   *  (e.g. fixing a typo'd unit code for an existing client).
   *  Returns the existing contract's id, or null if no exact (name + unit) match. */
  async findExactDuplicateId(projectName: string, clientName: string, unitCode: string): Promise<string | null> {
    if (!clientName.trim() || !unitCode.trim()) return null;
    const { data } = await this.db.from('contracts')
      .select('id')
      .eq('project_name', projectName)
      .ilike('client_name', clientName.trim())
      .filter('fields->>unit_code', 'ilike', unitCode.trim())
      .limit(1)
      .maybeSingle();
    return data?.id ?? null;
  }

  /** Update fields + client_name for existing contract by unit_code within a project.
   *  Merges new fields into existing ones — only non-empty values overwrite. */
  async updateContractByUnitCode(
    projectName: string,
    unitCode: string,
    updates: { client_name?: string; fields?: Record<string, string> }
  ): Promise<string | null> {
    const { data } = await this.db
      .from('contracts')
      .select('id, fields')
      .eq('project_name', projectName)
      .filter('fields->>unit_code', 'ilike', unitCode.trim())
      .limit(1)
      .single();
    if (!data) return null;

    // Merge: keep existing values for keys that are empty/missing in the update
    const existing: Record<string, string> = (data as any).fields ?? {};
    const incoming = updates.fields ?? {};
    const mergedFields: Record<string, string> = { ...existing };
    for (const [k, v] of Object.entries(incoming)) {
      if (v !== '' && v !== null && v !== undefined) mergedFields[k] = v;
    }

    const payload: Record<string, any> = { fields: mergedFields };
    if (updates.client_name) payload['client_name'] = updates.client_name;

    const { error } = await this.db.from('contracts').update(payload).eq('id', (data as any).id);
    return error ? null : (data as any).id;
  }

  /** Update fields + client_name for existing contract by client name within a project. */
  async updateContractByName(
    projectName: string,
    clientName: string,
    updates: { client_name?: string; fields?: Record<string, string> }
  ): Promise<string | null> {
    const { data } = await this.db
      .from('contracts')
      .select('id, fields')
      .eq('project_name', projectName)
      .ilike('client_name', clientName.trim())
      .limit(1)
      .single();
    if (!data) return null;

    const existing: Record<string, string> = (data as any).fields ?? {};
    const incoming = updates.fields ?? {};
    const mergedFields: Record<string, string> = { ...existing };
    for (const [k, v] of Object.entries(incoming)) {
      if (v !== '' && v !== null && v !== undefined) mergedFields[k] = v;
    }

    const payload: Record<string, any> = { fields: mergedFields };
    if (updates.client_name) payload['client_name'] = updates.client_name;

    const { error } = await this.db.from('contracts').update(payload).eq('id', (data as any).id);
    return error ? null : (data as any).id;
  }

  /** Sync paid/unpaid status of a contract's installments to match the given per-installment flags.
   *  paidFlags[0] = installment_number 1, paidFlags[1] = installment_number 2, etc.
   *  Only touches installments actually present, and only writes rows whose status changed. */
  async syncPaymentStatuses(contractId: string, paidFlags: boolean[]): Promise<boolean> {
    const { data, error } = await this.db
      .from('payments')
      .select('id, installment_number, paid')
      .eq('contract_id', contractId);
    if (error || !data) return false;

    const now = new Date().toISOString();
    const updates = data
      .filter(p => paidFlags[p.installment_number - 1] !== undefined && paidFlags[p.installment_number - 1] !== p.paid)
      .map(p => {
        const paid = paidFlags[p.installment_number - 1];
        return this.db.from('payments').update({ paid, paid_at: paid ? now : null }).eq('id', p.id);
      });

    const results = await Promise.all(updates);
    return results.every(r => !r.error);
  }

  /** Send an early reminder email for a single payment */
  async sendEarlyReminder(paymentId: string, projectName: string): Promise<{ sent: boolean; reminder_count?: number; limit_reached?: boolean; error?: string }> {
    const { data, error } = await this.db.functions.invoke('send-early-reminder', {
      body: { payment_id: paymentId, project_name: projectName },
    });
    if (error) return { sent: false, error: error.message };
    return data ?? { sent: false };
  }

  /** Delete a contract and its payments (CASCADE) */
  async deleteContract(id: string): Promise<boolean> {
    const { error } = await this.db.from('contracts').delete().eq('id', id);
    return !error;
  }

  /** Update client_name, contract_date, unit_price and/or fields of a contract */
  async updateContract(id: string, updates: { client_name?: string; contract_date?: string; unit_price?: number; fields?: Record<string, string> }): Promise<boolean> {
    const { error } = await this.db.from('contracts').update(updates).eq('id', id);
    return !error;
  }

  /** Update the amount and/or due_date of a single payment installment — used for one-off
   *  exceptions where a client's schedule/amount needs to diverge from the standard plan
   *  without touching the rest of their installments. */
  async updatePayment(id: string, updates: { amount?: number; due_date?: string }): Promise<boolean> {
    const { error } = await this.db.from('payments').update(updates).eq('id', id);
    return !error;
  }

  /** Permanently delete a single payment installment (e.g. a client renegotiated down to
   *  fewer installments). Use renumberPayments() afterwards to keep the remaining
   *  installments' numbering/labels sequential. */
  async deletePayment(id: string): Promise<boolean> {
    const { error } = await this.db.from('payments').delete().eq('id', id);
    return !error;
  }

  /** Renumbers a contract's remaining payments sequentially (1..n) in the given order —
   *  called after deletePayment() so installment_number/label stay consistent with their
   *  chronological position instead of leaving a gap. */
  async renumberPayments(orderedIds: string[]): Promise<boolean> {
    const results = await Promise.all(
      orderedIds.map((id, i) => this.db.from('payments').update({
        installment_number: i + 1,
        label: INSTALL_LABELS[i] ?? `الدفعة ${i + 1}`,
      }).eq('id', id))
    );
    return results.every(r => !r.error);
  }

  /** Recalculate and update due_date for all payments of a contract based on new contract date.
   *  Installment offsets: 0, 3, 6, 9, 12, 15 months from contract date. */
  async recalcPaymentDates(payments: PaymentRow[], contractDate: string): Promise<PaymentRow[]> {
    const OFFSETS = [0, 3, 6, 9, 12, 15];
    const [y, m, d] = contractDate.split('-').map(Number);

    const updated: PaymentRow[] = [];
    await Promise.all(
      payments.map((p, i) => {
        const dt = new Date(y, m - 1 + OFFSETS[i], d);
        const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        updated[i] = { ...p, due_date: iso };
        return this.db.from('payments').update({ due_date: iso }).eq('id', p.id);
      })
    );
    return updated;
  }
}
