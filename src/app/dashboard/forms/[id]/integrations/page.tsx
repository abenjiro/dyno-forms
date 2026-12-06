'use client';

import React, { useState, useEffect, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Users, Ticket, DollarSign, Edit3, RefreshCw } from 'lucide-react';
import { AuthNav } from '@/components/auth/AuthNav';
import { IntegrationsManager } from '@/components/integrations/IntegrationsManager';

function extractFields(schema: any): Array<{ name: string; label: string }> {
  const fields: Array<{ name: string; label: string }> = [];
  const seen = new Set<string>();
  function walk(node: any) {
    if (!node) return;
    if (node.isContainer && Array.isArray(node.children)) {
      node.children.forEach(walk);
    } else {
      const name = node.name || node.id;
      if (name && !seen.has(name)) {
        seen.add(name);
        fields.push({ name, label: node.label || node.fieldProps?.label || name });
      }
    }
  }
  if (schema?.root) walk(schema.root);
  return fields;
}

export default function FormIntegrationsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();

  const [form, setForm] = useState<any>(null);
  const [groups, setGroups] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const loadForm = async () => {
      try {
        const [formRes, groupsRes] = await Promise.all([
          fetch(`/api/forms/${encodeURIComponent(id)}`),
          fetch('/api/groups'),
        ]);

        if (!formRes.ok) {
          if (formRes.status === 401) {
            router.push('/login');
            return;
          }
          const err = await formRes.json();
          throw new Error(err.error || 'Failed to load form');
        }

        const formData = await formRes.json();
        setForm({
          ...formData.form,
          schema: formData.schema,
        });

        if (groupsRes.ok) {
          const gData = await groupsRes.json();
          setGroups((gData.groups || []).map((g: any) => ({ id: g.id, name: g.name })));
        }
      } catch (err: any) {
        setError(err.message || 'Error loading form');
      } finally {
        setLoading(false);
      }
    };

    loadForm();
  }, [id]);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <Link
              href={`/dashboard/forms/${encodeURIComponent(id)}/submissions`}
              className="p-2 -ml-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors"
              title="Back to Submissions"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>

            <div className="flex items-center space-x-2">
              <span className="font-semibold text-slate-900 text-sm">Forms</span>
              <span className="text-slate-300">/</span>
              <span className="font-semibold text-slate-900 text-sm truncate max-w-xs">
                {form?.title || 'Form'}
              </span>
              <span className="text-slate-300">/</span>
              <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                Integrations
              </span>
            </div>
          </div>

          <div className="flex items-center space-x-3">
            <Link
              href={`/dashboard/forms/${encodeURIComponent(id)}/submissions`}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
            >
              <Users className="w-3.5 h-3.5 text-blue-600" />
              <span>Responses</span>
            </Link>

            <Link
              href={`/dashboard/forms/${encodeURIComponent(id)}/vouchers`}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
            >
              <Ticket className="w-3.5 h-3.5 text-purple-600" />
              <span>Vouchers</span>
            </Link>

            <Link
              href={`/dashboard/forms/${encodeURIComponent(id)}/pricing`}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
            >
              <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
              <span>Pricing</span>
            </Link>

            <Link
              href={`/builder?id=${encodeURIComponent(id)}`}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
            >
              <Edit3 className="w-3.5 h-3.5 text-blue-600" />
              <span>Studio</span>
            </Link>

            <AuthNav />
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex-1 w-full">
        {loading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-16 flex flex-col items-center justify-center">
            <RefreshCw className="w-8 h-8 text-blue-600 animate-spin mb-2" />
            <p className="text-xs font-semibold text-slate-600">Loading form integrations...</p>
          </div>
        ) : error || !form?.orgId ? (
          <div className="bg-white rounded-2xl border border-red-200 p-12 text-center text-xs text-red-700">
            {error || 'Form organization metadata unavailable.'}
          </div>
        ) : (
          <IntegrationsManager
            mode="form"
            orgId={form.orgId}
            formId={form.id}
            formTitle={form.title}
            formGroupId={form.groupId}
            formFields={extractFields(form.schema)}
            groups={groups}
          />
        )}
      </main>
    </div>
  );
}
