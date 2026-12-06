'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, Webhook, ArrowLeft, ExternalLink } from 'lucide-react';
import { useFormBuilderStore } from '@/store/useFormBuilderStore';
import { IntegrationsManager } from '@/components/integrations/IntegrationsManager';
import { extractFieldsFromAst } from '@/lib/reportGenerator';

export function StudioIntegrationsPanel() {
  const schema = useFormBuilderStore((s) => s.schema);
  const setPreviewMode = useFormBuilderStore((s) => s.setPreviewMode);

  const [formMeta, setFormMeta] = useState<any>(null);
  const [groups, setGroups] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    const loadContext = async () => {
      setLoading(true);
      try {
        const [formRes, groupsRes] = await Promise.all([
          fetch(`/api/forms/${encodeURIComponent(schema.id)}`),
          fetch('/api/groups'),
        ]);

        if (!active) return;

        if (formRes.ok) {
          const data = await formRes.json();
          setFormMeta(data.form || null);
        } else {
          setFormMeta(null);
        }

        if (groupsRes.ok) {
          const gData = await groupsRes.json();
          setGroups((gData.groups || []).map((g: any) => ({ id: g.id, name: g.name })));
        }
      } catch (err) {
        console.warn('[StudioIntegrationsPanel] Failed to load form integrations metadata:', err);
        if (active) setFormMeta(null);
      } finally {
        if (active) setLoading(false);
      }
    };

    loadContext();
    return () => {
      active = false;
    };
  }, [schema.id]);

  const formFields = extractFieldsFromAst(schema).map((f) => ({
    name: f.name,
    label: f.label,
  }));

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-6">
      <div className="max-w-7xl mx-auto space-y-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setPreviewMode('edit')}
            className="inline-flex items-center space-x-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Form Canvas</span>
          </button>

          {formMeta?.id && (
            <div className="flex items-center space-x-2">
              <Link
                href={`/dashboard/forms/${encodeURIComponent(formMeta.id)}/submissions`}
                className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
              >
                <span>Submissions Explorer</span>
                <ExternalLink className="w-3 h-3" />
              </Link>
              <Link
                href={`/dashboard/forms/${encodeURIComponent(formMeta.id)}/integrations`}
                className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
              >
                <span>Open Full Page</span>
                <ExternalLink className="w-3 h-3" />
              </Link>
            </div>
          )}
        </div>

        {loading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-16 flex flex-col items-center justify-center">
            <RefreshCw className="w-7 h-7 text-blue-600 animate-spin mb-2" />
            <p className="text-xs font-semibold text-slate-600">Loading integration targets...</p>
          </div>
        ) : formMeta?.orgId && formMeta?.id ? (
          <IntegrationsManager
            mode="form"
            orgId={formMeta.orgId}
            formId={formMeta.id}
            formTitle={formMeta.title || schema.title}
            formGroupId={formMeta.groupId}
            formFields={formFields}
            groups={groups}
          />
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto">
              <Webhook className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-bold text-slate-900">
              Workspace Persistence Required for Form Integrations
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              This canvas is currently a local sample draft. Create or open a form from your Creator Dashboard to bind encrypted webhooks, CRM mappings, and batch pipelines, or manage Organization-wide endpoints.
            </p>
            <div className="flex items-center justify-center space-x-3 pt-2">
              <Link
                href="/dashboard"
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
              >
                Open Dashboard
              </Link>
              <Link
                href="/dashboard/integrations"
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
              >
                Organization Integrations
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
