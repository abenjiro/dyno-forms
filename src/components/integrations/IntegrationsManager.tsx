'use client';

import React, { useState, useEffect } from 'react';
import {
  Webhook,
  Plus,
  Play,
  Trash2,
  Edit3,
  CheckCircle2,
  AlertCircle,
  Clock,
  RefreshCw,
  ShieldCheck,
  Globe,
  Folder,
  FileText,
  X,
  Code2,
  Eye,
  RotateCcw,
  Send,
  Zap,
  Layers,
  Loader2,
} from 'lucide-react';
import clsx from 'clsx';

export interface IntegrationTargetItem {
  id: string;
  orgId: string;
  groupId: string | null;
  formId: string | null;
  scope: 'global' | 'group' | 'form';
  inheritedFrom?: 'global' | 'group' | 'form';
  name: string;
  targetUrl: string;
  httpMethod: string;
  authType: 'none' | 'api_key' | 'bearer' | 'basic' | 'hmac_sha256' | 'custom_headers';
  authHeaderKey: string | null;
  customHeaders: Record<string, string> | null;
  payloadTemplate: string | null;
  batchTemplate: string | null;
  triggerMode: 'realtime' | 'manual_only' | 'batch_daily' | 'batch_on_close';
  batchScheduleHour: number | null;
  maxRetries: number;
  isActive: boolean;
  hasSecret?: boolean;
  maskedSecret?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryLogItem {
  id: string;
  targetId: string;
  formId: string;
  submissionId: string | null;
  batchSubmissionIds?: string[] | null;
  triggerType: string;
  status: 'pending' | 'success' | 'failed' | 'retrying';
  requestPayload: any;
  responseStatus: number | null;
  responseBody: string | null;
  errorMessage: string | null;
  attempts: number;
  latencyMs: number | null;
  nextRetryAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  target?: {
    id: string;
    name: string;
    scope: string;
    targetUrl: string;
    httpMethod: string;
    triggerMode: string;
  };
}

interface GroupOption {
  id: string;
  name: string;
}

interface IntegrationsManagerProps {
  mode: 'org' | 'form';
  orgId: string;
  formId?: string;
  formTitle?: string;
  formGroupId?: string | null;
  formFields?: Array<{ name: string; label: string }>;
  groups?: GroupOption[];
}

const DEFAULT_SINGLE_TEMPLATE = `{
  "event": "form.submission",
  "submission_id": "{{submissionId}}",
  "submitted_at": "{{submittedAt | isoDate}}",
  "form_title": "{{formTitle}}",
  "data": {
    "applicant_name": "{{fullName}}",
    "applicant_email": "{{email | lowercase}}"
  }
}`;

const DEFAULT_BATCH_TEMPLATE = `{
  "batch_id": "{{batchId}}",
  "exported_at": "{{exportedAt}}",
  "form_title": "{{formTitle}}",
  "total_records": {{recordCount}},
  "records": [
    {{#each records}}
    {
      "index": {{@index}},
      "submission_id": "{{this.submissionId}}",
      "payload": {{this.payload}}
    }
    {{/each}}
  ]
}`;

export function IntegrationsManager({
  mode,
  orgId,
  formId,
  formTitle,
  formGroupId,
  formFields = [],
  groups = [],
}: IntegrationsManagerProps) {
  const [activeTab, setActiveTab] = useState<'targets' | 'logs'>('targets');
  const [targets, setTargets] = useState<IntegrationTargetItem[]>([]);
  const [logs, setLogs] = useState<DeliveryLogItem[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(true);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logStatusFilter, setLogStatusFilter] = useState<string>('all');
  const [error, setError] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  // Modal Create/Edit State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Form fields for target
  const [name, setName] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [httpMethod, setHttpMethod] = useState('POST');
  const [scope, setScope] = useState<'global' | 'group' | 'form'>(mode === 'form' ? 'form' : 'global');
  const [selectedGroupId, setSelectedGroupId] = useState<string>(formGroupId || groups[0]?.id || '');
  const [triggerMode, setTriggerMode] = useState<
    'realtime' | 'manual_only' | 'batch_daily' | 'batch_on_close'
  >('realtime');
  const [batchScheduleHour, setBatchScheduleHour] = useState<number>(23);
  const [authType, setAuthType] = useState<
    'none' | 'api_key' | 'bearer' | 'basic' | 'hmac_sha256'
  >('none');
  const [authHeaderKey, setAuthHeaderKey] = useState('x-api-key');
  const [authSecret, setAuthSecret] = useState('');
  const [hasExistingSecret, setHasExistingSecret] = useState(false);
  const [payloadTemplate, setPayloadTemplate] = useState('');
  const [batchTemplate, setBatchTemplate] = useState('');
  const [reportFormat, setReportFormat] = useState<'none' | 'csv' | 'xls' | 'json' | 'all'>('none');
  const [editingCustomHeaders, setEditingCustomHeaders] = useState<Record<string, string> | null>(null);
  const [maxRetries, setMaxRetries] = useState(3);
  const [isActive, setIsActive] = useState(true);

  // Test Ping State
  const [testingPing, setTestingPing] = useState(false);
  const [pingResult, setPingResult] = useState<any | null>(null);

  // Inspect Log Drawer State
  const [inspectedLog, setInspectedLog] = useState<DeliveryLogItem | null>(null);
  const [retryingLogId, setRetryingLogId] = useState<string | null>(null);

  const loadTargets = async () => {
    setLoadingTargets(true);
    setError(null);
    try {
      const url =
        mode === 'form' && formId
          ? `/api/integrations?formId=${encodeURIComponent(formId)}&effective=true&includeInactive=true`
          : `/api/integrations?orgId=${encodeURIComponent(orgId)}`;
      const res = await fetch(url);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to load integration targets');
      }
      const data = await res.json();
      setTargets(data.targets || []);
    } catch (err: any) {
      setError(err.message || 'Error loading integrations');
    } finally {
      setLoadingTargets(false);
    }
  };

  const loadLogs = async () => {
    setLoadingLogs(true);
    try {
      const params = new URLSearchParams({ limit: '50' });
      if (mode === 'form' && formId) {
        params.set('formId', formId);
      } else {
        params.set('orgId', orgId);
      }
      if (logStatusFilter !== 'all') {
        params.set('status', logStatusFilter);
      }

      const res = await fetch(`/api/integrations/logs?${params}`);
      if (res.ok) {
        const data = await res.json();
        setLogs(data.logs || []);
      }
    } catch (err) {
      console.error('Failed to load delivery logs:', err);
    } finally {
      setLoadingLogs(false);
    }
  };

  useEffect(() => {
    loadTargets();
  }, [orgId, formId, mode]);

  useEffect(() => {
    if (activeTab === 'logs') {
      loadLogs();
    }
  }, [activeTab, logStatusFilter, orgId, formId]);

  const openCreateModal = () => {
    setEditingId(null);
    setName('');
    setTargetUrl('');
    setHttpMethod('POST');
    setScope(mode === 'form' ? 'form' : 'global');
    setSelectedGroupId(formGroupId || groups[0]?.id || '');
    setTriggerMode('realtime');
    setBatchScheduleHour(23);
    setAuthType('none');
    setAuthHeaderKey('x-api-key');
    setAuthSecret('');
    setHasExistingSecret(false);
    setPayloadTemplate(DEFAULT_SINGLE_TEMPLATE);
    setBatchTemplate('');
    setReportFormat('none');
    setEditingCustomHeaders(null);
    setMaxRetries(3);
    setIsActive(true);
    setPingResult(null);
    setIsModalOpen(true);
  };

  const openEditModal = (t: IntegrationTargetItem) => {
    setEditingId(t.id);
    setName(t.name);
    setTargetUrl(t.targetUrl);
    setHttpMethod(t.httpMethod || 'POST');
    setScope(t.scope);
    setSelectedGroupId(t.groupId || formGroupId || groups[0]?.id || '');
    setTriggerMode(t.triggerMode);
    setBatchScheduleHour(t.batchScheduleHour ?? 0);
    setAuthType((t.authType as any) === 'custom_headers' ? 'none' : (t.authType as any));
    setAuthHeaderKey(t.authHeaderKey || 'x-api-key');
    setAuthSecret('');
    setHasExistingSecret(Boolean(t.hasSecret));
    setPayloadTemplate(t.payloadTemplate || '');
    setBatchTemplate(t.batchTemplate || '');
    const existingFmt = (t.customHeaders?.['X-Dyno-Report-Format'] ||
      t.customHeaders?.['x-dyno-report-format'] ||
      'none') as any;
    setReportFormat(['csv', 'xls', 'json', 'all'].includes(existingFmt) ? existingFmt : 'none');
    setEditingCustomHeaders(t.customHeaders || null);
    setMaxRetries(t.maxRetries || 3);
    setIsActive(t.isActive);
    setPingResult(null);
    setIsModalOpen(true);
  };

  const handleSaveTarget = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const nextHeaders: Record<string, string> = { ...(editingCustomHeaders || {}) };
      delete nextHeaders['x-dyno-report-format'];
      if (triggerMode !== 'realtime' && reportFormat !== 'none') {
        nextHeaders['X-Dyno-Report-Format'] = reportFormat;
      } else {
        delete nextHeaders['X-Dyno-Report-Format'];
      }

      const payload: Record<string, any> = {
        name: name.trim(),
        targetUrl: targetUrl.trim(),
        httpMethod,
        scope,
        orgId,
        groupId: scope === 'group' ? selectedGroupId : null,
        formId: scope === 'form' ? formId : null,
        triggerMode,
        batchScheduleHour: triggerMode === 'batch_daily' ? Number(batchScheduleHour) : 0,
        authType,
        authHeaderKey: authType === 'api_key' ? authHeaderKey.trim() : null,
        customHeaders: Object.keys(nextHeaders).length > 0 ? nextHeaders : null,
        payloadTemplate: payloadTemplate.trim() || null,
        batchTemplate: batchTemplate.trim() || null,
        maxRetries: Number(maxRetries) || 3,
        isActive,
      };

      if (authSecret.trim()) {
        payload.authSecret = authSecret.trim();
      } else if (authType === 'none') {
        payload.authSecret = null;
      }

      const url = editingId ? `/api/integrations/${editingId}` : '/api/integrations';
      const method = editingId ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save integration target');
      }

      setIsModalOpen(false);
      setBannerMessage(data.message || 'Integration target saved.');
      setTimeout(() => setBannerMessage(null), 4000);
      loadTargets();
    } catch (err: any) {
      alert(err.message || 'Error saving integration target');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTarget = async (id: string, targetName: string) => {
    if (!confirm(`Delete integration "${targetName}" and all its delivery logs?`)) return;
    try {
      const res = await fetch(`/api/integrations/${id}`, { method: 'DELETE' });
      if (res.ok) {
        loadTargets();
      }
    } catch (err) {
      console.error('Failed to delete target:', err);
    }
  };

  const handleToggleActive = async (t: IntegrationTargetItem) => {
    try {
      const res = await fetch(`/api/integrations/${t.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !t.isActive }),
      });
      if (res.ok) {
        loadTargets();
      }
    } catch (err) {
      console.error('Failed to toggle active state:', err);
    }
  };

  const handleTestPing = async () => {
    if (!targetUrl.trim()) {
      alert('Please enter a Target URL first.');
      return;
    }

    setTestingPing(true);
    setPingResult(null);

    try {
      // Build sample values from formFields if available
      const sampleValues: Record<string, any> = {
        fullName: 'Alice Walker',
        email: 'alice.walker@university.edu',
        phone: '+1-555-839-2019',
        department: 'Computer Science',
      };
      for (const f of formFields) {
        if (sampleValues[f.name] === undefined) {
          sampleValues[f.name] = `Sample ${f.label}`;
        }
      }

      const isBatchMode = triggerMode === 'batch_daily' || triggerMode === 'batch_on_close';

      let res: Response;
      if (editingId && !authSecret.trim() && hasExistingSecret) {
        // Test saved target using stored vaulted secret
        res = await fetch(`/api/integrations/${editingId}/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            payloadTemplate: payloadTemplate.trim() || null,
            batchTemplate: batchTemplate.trim() || null,
            isBatch: isBatchMode,
            values: sampleValues,
          }),
        });
      } else {
        res = await fetch('/api/integrations/test-ping', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetUrl: targetUrl.trim(),
            httpMethod,
            authType,
            authHeaderKey: authType === 'api_key' ? authHeaderKey.trim() : null,
            authSecret: authSecret.trim() || null,
            payloadTemplate: payloadTemplate.trim() || null,
            batchTemplate: batchTemplate.trim() || null,
            isBatch: isBatchMode,
            formId,
            values: sampleValues,
          }),
        });
      }

      const data = await res.json();
      setPingResult(data);
    } catch (err: any) {
      setPingResult({ success: false, error: err.message || 'Test ping failed' });
    } finally {
      setTestingPing(false);
    }
  };

  const handleRetryLog = async (logId: string) => {
    setRetryingLogId(logId);
    try {
      const res = await fetch('/api/integrations/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logId }),
      });
      const data = await res.json();
      if (data.outcome) {
        setBannerMessage(
          `Retry ${data.outcome.status === 'success' ? 'succeeded' : 'completed with status: ' + data.outcome.status}`
        );
        setTimeout(() => setBannerMessage(null), 4000);
      }
      loadLogs();
    } catch (err) {
      console.error('Retry failed:', err);
    } finally {
      setRetryingLogId(null);
    }
  };

  const handleFlushCloseBatch = async () => {
    if (!formId) return;
    try {
      const res = await fetch('/api/integrations/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'close_flush', formId }),
      });
      const data = await res.json();
      setBannerMessage(
        data.dispatchedCount > 0
          ? `Closure batch dispatched to ${data.dispatchedCount} target(s) (${data.succeededCount} succeeded).`
          : 'No un-synced submissions found for closure targets.'
      );
      setTimeout(() => setBannerMessage(null), 5000);
      if (activeTab === 'logs') loadLogs();
    } catch (err: any) {
      alert(err.message || 'Failed to flush closure batch');
    }
  };

  const insertVariable = (token: string) => {
    setPayloadTemplate((prev) => (prev ? `${prev}\n  "field": "${token}"` : token));
  };

  const scopeBadge = (s: string) => {
    if (s === 'global') {
      return (
        <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 border border-indigo-200">
          <Globe className="w-3 h-3" />
          <span>Global</span>
        </span>
      );
    }
    if (s === 'group') {
      return (
        <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-50 text-amber-700 border border-amber-200">
          <Folder className="w-3 h-3" />
          <span>Group</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-blue-50 text-blue-700 border border-blue-200">
        <FileText className="w-3 h-3" />
        <span>Form</span>
      </span>
    );
  };

  const triggerLabel = (tm: string, hour?: number | null) => {
    switch (tm) {
      case 'realtime':
        return 'Real-Time (On Submit)';
      case 'manual_only':
        return 'Manual Dispatch Only';
      case 'batch_daily':
        return `End-of-Day Batch (${String(hour ?? 0).padStart(2, '0')}:00 UTC)`;
      case 'batch_on_close':
        return 'Batch on Form Closure';
      default:
        return tm;
    }
  };

  const statusBadge = (status: string) => {
    switch (status) {
      case 'success':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'retrying':
        return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'failed':
        return 'bg-red-50 text-red-700 border-red-200';
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  return (
    <div className="space-y-6">
      {/* Banner Alert */}
      {bannerMessage && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{bannerMessage}</span>
          </div>
          <button onClick={() => setBannerMessage(null)} className="text-emerald-600 hover:text-emerald-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sub-header & Action Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
        <div>
          <h1 className="text-lg font-bold text-slate-900 flex items-center space-x-2">
            <Webhook className="w-5 h-5 text-blue-600" />
            <span>
              {mode === 'form'
                ? `Integrations & Data Pipelines — ${formTitle || 'Form'}`
                : 'Organization & Group Integration Endpoints'}
            </span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            {mode === 'form'
              ? 'Push submissions to external APIs, CRMs, or queues using zero-code payload formatting. Includes inherited Global and Group pipelines.'
              : 'Define Global (all forms) or Group-scoped outbound endpoints, encrypted auth secrets, and batch schedules.'}
          </p>
        </div>

        <div className="flex items-center space-x-2.5 shrink-0">
          {mode === 'form' && formId && (
            <button
              type="button"
              onClick={handleFlushCloseBatch}
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
              title="Trigger batch_on_close endpoints for un-synced responses"
            >
              <Zap className="w-3.5 h-3.5 text-amber-600" />
              <span>Flush Closure Batch</span>
            </button>
          )}

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>New Integration Target</span>
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center space-x-2 border-b border-slate-200">
        <button
          type="button"
          onClick={() => setActiveTab('targets')}
          className={clsx(
            'px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors flex items-center space-x-2',
            activeTab === 'targets'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          )}
        >
          <Layers className="w-4 h-4" />
          <span>Configured Endpoints ({targets.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('logs')}
          className={clsx(
            'px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors flex items-center space-x-2',
            activeTab === 'logs'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          )}
        >
          <Clock className="w-4 h-4" />
          <span>Delivery Audit Logs</span>
        </button>
      </div>

      {/* TAB 1: CONFIGURED ENDPOINTS */}
      {activeTab === 'targets' ? (
        loadingTargets ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 flex flex-col items-center justify-center">
            <RefreshCw className="w-7 h-7 text-blue-600 animate-spin mb-2" />
            <p className="text-xs font-semibold text-slate-600">Loading integration pipelines...</p>
          </div>
        ) : error ? (
          <div className="bg-white rounded-2xl border border-red-200 p-8 text-center text-xs text-red-700">
            {error}
          </div>
        ) : targets.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-14 text-center shadow-xs">
            <div className="w-14 h-14 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center mx-auto mb-3">
              <Webhook className="w-7 h-7" />
            </div>
            <h3 className="text-sm font-bold text-slate-900">No Integration Endpoints Configured</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Connect Salesforce, HubSpot, SAP, AWS SQS, or any custom REST endpoint with zero-code JSON formatting and encrypted credentials.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-5 inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
            >
              <Plus className="w-4 h-4" />
              <span>Add First Endpoint</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {targets.map((t) => (
              <div
                key={t.id}
                className={clsx(
                  'bg-white rounded-2xl border p-5 shadow-xs transition-all flex flex-col justify-between space-y-4',
                  t.isActive ? 'border-slate-200' : 'border-slate-200 opacity-65 bg-slate-50/60'
                )}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex items-center flex-wrap gap-2">
                        <h3 className="text-sm font-bold text-slate-900">{t.name}</h3>
                        {scopeBadge(t.scope)}
                        {t.hasSecret && (
                          <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <ShieldCheck className="w-3 h-3" />
                            <span>{t.authType.toUpperCase()}</span>
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 break-all">
                        <span className="font-bold text-slate-700 mr-1.5">{t.httpMethod}</span>
                        {t.targetUrl}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleToggleActive(t)}
                      className={clsx(
                        'px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border shrink-0',
                        t.isActive
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-slate-100 text-slate-500 border-slate-200'
                      )}
                    >
                      {t.isActive ? 'Active' : 'Paused'}
                    </button>
                  </div>

                  <div className="flex items-center flex-wrap gap-3 text-[11px] text-slate-600 pt-1">
                    <span className="inline-flex items-center space-x-1 bg-slate-100 px-2.5 py-1 rounded-lg font-medium">
                      <Clock className="w-3.5 h-3.5 text-slate-500" />
                      <span>{triggerLabel(t.triggerMode, t.batchScheduleHour)}</span>
                    </span>
                    <span className="inline-flex items-center space-x-1 bg-slate-100 px-2.5 py-1 rounded-lg font-medium">
                      <Code2 className="w-3.5 h-3.5 text-slate-500" />
                      <span>{t.payloadTemplate ? 'Custom Template' : 'Standard JSON'}</span>
                    </span>
                    {(t.customHeaders?.['X-Dyno-Report-Format'] ||
                      t.customHeaders?.['x-dyno-report-format']) && (
                      <span className="inline-flex items-center space-x-1 bg-indigo-50 text-indigo-700 border border-indigo-200 px-2.5 py-1 rounded-lg font-semibold uppercase">
                        <span>
                          Report:{' '}
                          {t.customHeaders?.['X-Dyno-Report-Format'] ||
                            t.customHeaders?.['x-dyno-report-format']}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                  <span className="text-[11px] text-slate-400">
                    Max Retries: {t.maxRetries}
                  </span>

                  <div className="flex items-center space-x-1.5">
                    <button
                      type="button"
                      onClick={() => openEditModal(t)}
                      className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Configure & Test</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteTarget(t.id, t.name)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                      title="Delete Target"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        /* TAB 2: DELIVERY AUDIT LOGS */
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/50">
            <div className="flex items-center space-x-2">
              {(['all', 'success', 'retrying', 'failed'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setLogStatusFilter(s)}
                  className={clsx(
                    'px-3 py-1 rounded-lg text-xs font-semibold capitalize transition-colors',
                    logStatusFilter === s
                      ? 'bg-slate-900 text-white'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  )}
                >
                  {s}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={loadLogs}
              disabled={loadingLogs}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              <RefreshCw className={clsx('w-3.5 h-3.5', loadingLogs && 'animate-spin')} />
              <span>Refresh</span>
            </button>
          </div>

          {loadingLogs ? (
            <div className="p-12 text-center text-xs text-slate-500">Loading delivery logs...</div>
          ) : logs.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500">
              No outbound delivery attempts recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                  <tr>
                    <th className="py-3 px-4">Endpoint</th>
                    <th className="py-3 px-4">Trigger</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">HTTP</th>
                    <th className="py-3 px-4">Latency</th>
                    <th className="py-3 px-4">Attempts</th>
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {logs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{log.target?.name || 'Target'}</div>
                        <div className="text-[10px] font-mono text-slate-400 truncate max-w-xs">
                          {log.target?.targetUrl}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px]">
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                          {log.triggerType}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={clsx(
                            'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border',
                            statusBadge(log.status)
                          )}
                        >
                          {log.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono">
                        {log.responseStatus ?? '—'}
                      </td>
                      <td className="py-3 px-4 font-mono">
                        {log.latencyMs !== null ? `${log.latencyMs}ms` : '—'}
                      </td>
                      <td className="py-3 px-4">{log.attempts}</td>
                      <td className="py-3 px-4 text-slate-500 whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end space-x-1.5">
                          <button
                            type="button"
                            onClick={() => setInspectedLog(log)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50"
                            title="Inspect Payload & Response"
                          >
                            <Eye className="w-4 h-4" />
                          </button>

                          {log.status !== 'success' && (
                            <button
                              type="button"
                              onClick={() => handleRetryLog(log.id)}
                              disabled={retryingLogId === log.id}
                              className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-semibold"
                            >
                              <RotateCcw
                                className={clsx('w-3 h-3', retryingLogId === log.id && 'animate-spin')}
                              />
                              <span>Retry</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* CREATE / EDIT & TEST PING MODAL */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden my-8 flex flex-col max-h-[90vh]">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div className="flex items-center space-x-2">
                <Webhook className="w-5 h-5 text-blue-600" />
                <h2 className="text-base font-bold text-slate-900">
                  {editingId ? 'Configure & Test Integration' : 'New Integration Endpoint'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveTarget} className="p-6 overflow-y-auto space-y-6 flex-1">
              {/* Row 1: Basic Target & Scope */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Integration Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Salesforce Leads Webhook"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Hierarchy Scope
                  </label>
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs text-slate-900 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  >
                    <option value="global">Global (All Forms in Workspace)</option>
                    <option value="group" disabled={groups.length === 0 && !formGroupId}>
                      Form Group / Cohort
                    </option>
                    {formId && <option value="form">This Form Only</option>}
                  </select>
                </div>

                {scope === 'group' ? (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Target Form Group
                    </label>
                    <select
                      value={selectedGroupId}
                      onChange={(e) => setSelectedGroupId(e.target.value)}
                      required
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs text-slate-900 bg-white"
                    >
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      HTTP Method
                    </label>
                    <select
                      value={httpMethod}
                      onChange={(e) => setHttpMethod(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs text-slate-900 bg-white"
                    >
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="PATCH">PATCH</option>
                    </select>
                  </div>
                )}
              </div>

              {/* Row 2: Destination URL & Trigger Mode */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Destination API / Queue Endpoint URL *
                  </label>
                  <input
                    type="url"
                    required
                    value={targetUrl}
                    onChange={(e) => setTargetUrl(e.target.value)}
                    placeholder="https://api.receiving-system.com/v1/ingest"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Dispatch Trigger Mode
                  </label>
                  <select
                    value={triggerMode}
                    onChange={(e) => setTriggerMode(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs text-slate-900 bg-white"
                  >
                    <option value="realtime">Real-Time (On Submit)</option>
                    <option value="manual_only">Manual Push Only</option>
                    <option value="batch_daily">End-of-Day Scheduled Batch</option>
                    <option value="batch_on_close">Batch Upon Form Closure / Cap</option>
                  </select>
                </div>
              </div>

              {/* Optional Daily Hour + Max Retries */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Authentication Scheme (AES-256 Encrypted)
                  </label>
                  <select
                    value={authType}
                    onChange={(e) => setAuthType(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs text-slate-900 bg-white"
                  >
                    <option value="none">None (Public Webhook)</option>
                    <option value="api_key">Custom Header Key (e.g. x-api-key)</option>
                    <option value="bearer">Bearer Token</option>
                    <option value="basic">Basic Auth (username:password)</option>
                    <option value="hmac_sha256">HMAC-SHA256 (X-Dyno-Signature)</option>
                  </select>
                </div>

                {authType === 'api_key' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Header Name
                    </label>
                    <input
                      type="text"
                      value={authHeaderKey}
                      onChange={(e) => setAuthHeaderKey(e.target.value)}
                      placeholder="x-api-key"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono text-slate-900"
                    />
                  </div>
                )}

                {authType !== 'none' && (
                  <div className={authType === 'api_key' ? '' : 'md:col-span-2'}>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Secret / Token / Credentials
                    </label>
                    <input
                      type="password"
                      value={authSecret}
                      onChange={(e) => setAuthSecret(e.target.value)}
                      placeholder={
                        hasExistingSecret
                          ? '•••••••••••• (leave blank to keep stored secret)'
                          : 'Enter API key, Bearer token, or user:pass'
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono text-slate-900"
                    />
                  </div>
                )}
              </div>

              {triggerMode === 'batch_daily' && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between">
                  <span className="text-xs font-semibold text-amber-900">
                    End-of-Day Schedule Hour (UTC 0–23)
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={batchScheduleHour}
                    onChange={(e) => setBatchScheduleHour(Number(e.target.value))}
                    className="w-24 px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-xs font-mono text-slate-900"
                  />
                </div>
              )}

              {/* Zero-Code Payload Template Editor */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700">
                    Zero-Code Payload Template (JSON with &#123;&#123;variables&#125;&#125;)
                  </label>
                  <button
                    type="button"
                    onClick={() => setPayloadTemplate(DEFAULT_SINGLE_TEMPLATE)}
                    className="text-[11px] font-semibold text-blue-600 hover:underline"
                  >
                    Load Example Template
                  </button>
                </div>

                {/* Clickable Variable Chips */}
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {[
                    '{{submissionId}}',
                    '{{submittedAt | isoDate}}',
                    '{{formTitle}}',
                    '{{groupName}}',
                    ...formFields.map((f) => `{{${f.name}}}`),
                  ].map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => insertVariable(tag)}
                      className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 text-[10px] font-mono text-slate-700 transition-colors"
                    >
                      {tag}
                    </button>
                  ))}
                </div>

                <textarea
                  rows={7}
                  value={payloadTemplate}
                  onChange={(e) => setPayloadTemplate(e.target.value)}
                  placeholder="Leave blank to send Dyno Forms standard normalized JSON payload..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-mono text-slate-900 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>

              {/* Optional Batch Envelope & Automated Report Attachment */}
              {(triggerMode === 'batch_daily' ||
                triggerMode === 'batch_on_close' ||
                triggerMode === 'manual_only') && (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <span className="text-xs font-bold text-indigo-950 block">
                        Automated Batch Report Attachment
                      </span>
                      <span className="text-[11px] text-indigo-700">
                        Automatically generate and attach formatted CSV, Excel, or JSON digest files to batch dispatches.
                      </span>
                    </div>
                    <select
                      value={reportFormat}
                      onChange={(e) => setReportFormat(e.target.value as any)}
                      className="px-3 py-1.5 rounded-lg border border-indigo-300 bg-white text-xs font-semibold text-slate-900 shrink-0"
                    >
                      <option value="none">None (Payload Only)</option>
                      <option value="csv">Attach CSV Report (.csv)</option>
                      <option value="xls">Attach Excel Workbook (.xls)</option>
                      <option value="json">Attach JSON Summary Digest</option>
                      <option value="all">Attach All (CSV + Excel + JSON)</option>
                    </select>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-700">
                        Batch Array Envelope Template (Optional)
                      </label>
                      <button
                        type="button"
                        onClick={() => setBatchTemplate(DEFAULT_BATCH_TEMPLATE)}
                        className="text-[11px] font-semibold text-blue-600 hover:underline"
                      >
                        Insert &#123;&#123;#each records&#125;&#125; Wrapper
                      </button>
                    </div>
                    <textarea
                      rows={5}
                      value={batchTemplate}
                      onChange={(e) => setBatchTemplate(e.target.value)}
                      placeholder="Optional envelope for batch payloads. Leave blank for default { batchId, recordCount, records: [...] }."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-mono text-slate-900 bg-slate-50 focus:bg-white"
                    />
                  </div>
                </div>
              )}

              {/* Live Test Ping Simulator */}
              <div className="p-4 rounded-2xl bg-slate-900 text-slate-100 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-white flex items-center space-x-1.5">
                      <Play className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Live Payload Preview & Endpoint Test Ping</span>
                    </h4>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Tests template rendering, SSRF guard, and live HTTP handshake with your endpoint.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleTestPing}
                    disabled={testingPing}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-60"
                  >
                    {testingPing ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Pinging...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        <span>Test Ping Endpoint</span>
                      </>
                    )}
                  </button>
                </div>

                {pingResult && (
                  <div className="pt-3 border-t border-slate-800 space-y-2 text-[11px] font-mono">
                    <div className="flex items-center space-x-3">
                      <span
                        className={clsx(
                          'px-2 py-0.5 rounded font-bold',
                          pingResult.success
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-red-500/20 text-red-300'
                        )}
                      >
                        {pingResult.success ? 'HTTP SUCCESS' : 'PING FAILED'}
                      </span>
                      {pingResult.response && (
                        <>
                          <span className="text-slate-300">
                            Status: {pingResult.response.status} {pingResult.response.statusText}
                          </span>
                          <span className="text-slate-400">
                            Latency: {pingResult.response.latencyMs}ms
                          </span>
                        </>
                      )}
                      {pingResult.error && (
                        <span className="text-red-300">{pingResult.error}</span>
                      )}
                    </div>

                    {pingResult.transformedPayload && (
                      <div>
                        <span className="text-slate-400 block mb-1">Transformed Payload Sent:</span>
                        <pre className="bg-slate-950 p-2.5 rounded-lg overflow-x-auto text-emerald-300 max-h-40">
                          {JSON.stringify(pingResult.transformedPayload, null, 2)}
                        </pre>
                      </div>
                    )}

                    {pingResult.response?.bodySnippet && (
                      <div>
                        <span className="text-slate-400 block mb-1">Remote Response Body:</span>
                        <pre className="bg-slate-950 p-2.5 rounded-lg overflow-x-auto text-slate-300 max-h-28">
                          {pingResult.response.bodySnippet}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Footer Buttons */}
              <div className="flex items-center justify-between pt-4 border-t border-slate-200">
                <label className="inline-flex items-center space-x-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Endpoint Active</span>
                </label>

                <div className="flex items-center space-x-2.5">
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs disabled:opacity-60"
                  >
                    {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Integration'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* INSPECT DELIVERY LOG DRAWER */}
      {inspectedLog && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex justify-end">
          <div className="w-full max-w-xl bg-white h-full shadow-2xl flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Delivery Log Inspection</h3>
                <p className="text-[11px] font-mono text-slate-500">{inspectedLog.id}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedLog(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
                <div>
                  <span className="text-slate-400 block">Status</span>
                  <span className="font-bold uppercase text-slate-900">{inspectedLog.status}</span>
                </div>
                <div>
                  <span className="text-slate-400 block">HTTP Code / Latency</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {inspectedLog.responseStatus ?? 'N/A'} ({inspectedLog.latencyMs ?? 0}ms)
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Trigger</span>
                  <span className="font-mono text-slate-800">{inspectedLog.triggerType}</span>
                </div>
                <div>
                  <span className="text-slate-400 block">Attempts</span>
                  <span className="font-semibold text-slate-800">{inspectedLog.attempts}</span>
                </div>
              </div>

              {inspectedLog.errorMessage && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 font-mono text-[11px]">
                  {inspectedLog.errorMessage}
                </div>
              )}

              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block mb-1.5">
                  Outbound Transformed Payload
                </span>
                <pre className="bg-slate-900 text-emerald-300 p-3.5 rounded-xl font-mono text-[11px] overflow-x-auto max-h-64">
                  {JSON.stringify(inspectedLog.requestPayload, null, 2)}
                </pre>
              </div>

              {inspectedLog.responseBody && (
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block mb-1.5">
                    Receiving System Response Body
                  </span>
                  <pre className="bg-slate-100 text-slate-800 p-3.5 rounded-xl font-mono text-[11px] overflow-x-auto max-h-48">
                    {inspectedLog.responseBody}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
