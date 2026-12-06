'use client';

import React, { useEffect, useState } from 'react';
import {
  X,
  RefreshCw,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Clock,
  Webhook,
  Copy,
  Check,
  Paperclip,
} from 'lucide-react';
import clsx from 'clsx';
import type { DeliveryLogItem } from './IntegrationsManager';

interface DeliveryLogsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  formId: string;
  submissionId?: string | null;
  onClearSubmissionFilter?: () => void;
  onAfterRetry?: () => void;
}

export function DeliveryLogsDrawer({
  isOpen,
  onClose,
  formId,
  submissionId,
  onClearSubmissionFilter,
  onAfterRetry,
}: DeliveryLogsDrawerProps) {
  const [logs, setLogs] = useState<DeliveryLogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'success' | 'retrying' | 'failed' | 'pending'>('all');
  const [selectedLog, setSelectedLog] = useState<DeliveryLogItem | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  const loadLogs = async () => {
    if (!formId) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        formId,
        limit: '50',
      });
      if (submissionId) {
        params.set('submissionId', submissionId);
      }
      if (statusFilter !== 'all') {
        params.set('status', statusFilter);
      }
      const res = await fetch(`/api/integrations/logs?${params}`);
      if (res.ok) {
        const data = await res.json();
        const nextLogs: DeliveryLogItem[] = data.logs || [];
        setLogs(nextLogs);
        setSelectedLog((prev) => {
          if (prev) {
            const match = nextLogs.find((l) => l.id === prev.id);
            if (match) return match;
          }
          return nextLogs[0] || null;
        });
      }
    } catch (err) {
      console.error('[DeliveryLogsDrawer] Failed to fetch logs:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadLogs();
    }
  }, [isOpen, formId, submissionId, statusFilter]);

  const handleRetry = async (logId: string) => {
    setRetryingId(logId);
    setBanner(null);
    try {
      const res = await fetch('/api/integrations/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logId }),
      });
      const data = await res.json();
      if (data.outcome) {
        const ok = data.outcome.status === 'success';
        setBanner({
          ok,
          text: ok
            ? `Retry succeeded (HTTP ${data.outcome.responseStatus ?? 200})`
            : `Retry finished with status "${data.outcome.status}": ${data.outcome.errorMessage || 'Check error log'}`,
        });
      }
      await loadLogs();
      onAfterRetry?.();
    } catch (err: any) {
      setBanner({ ok: false, text: err.message || 'Retry request failed' });
    } finally {
      setRetryingId(null);
    }
  };

  const handleCopy = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  if (!isOpen) return null;

  const statusPill = (status: string) => {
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

  const statusLabel = (status: string) => {
    if (status === 'success') return 'Delivered';
    if (status === 'retrying') return 'Retrying';
    if (status === 'failed') return 'Failed';
    return 'Pending';
  };

  const attachments = Array.isArray(selectedLog?.requestPayload?.attachments)
    ? selectedLog!.requestPayload.attachments
    : [];

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-slate-900/40 backdrop-blur-xs flex justify-end">
      <div className="w-full max-w-4xl bg-white h-full shadow-2xl flex flex-col">
        {/* Drawer Header */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div>
            <div className="flex items-center space-x-2">
              <Webhook className="w-4 h-4 text-blue-600" />
              <h2 className="text-base font-bold text-slate-900">
                Integration Delivery Logs
              </h2>
              {submissionId && (
                <span className="inline-flex items-center space-x-1.5 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-mono">
                  <span>Submission {submissionId.slice(0, 8)}...</span>
                  {onClearSubmissionFilter && (
                    <button
                      type="button"
                      onClick={onClearSubmissionFilter}
                      className="text-blue-500 hover:text-blue-800"
                      title="Show all form logs"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Inspect outbound transformed payloads, HTTP response codes, error messages, and trigger retries.
            </p>
          </div>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={loadLogs}
              disabled={loading}
              className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              <RefreshCw className={clsx('w-3.5 h-3.5', loading && 'animate-spin')} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-700 rounded-xl hover:bg-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="px-6 py-2.5 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
          <div className="flex items-center space-x-1.5">
            {(['all', 'success', 'retrying', 'failed', 'pending'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatusFilter(s)}
                className={clsx(
                  'px-2.5 py-1 rounded-lg text-xs font-semibold capitalize transition-colors',
                  statusFilter === s
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                )}
              >
                {s === 'success' ? 'Delivered' : s}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-slate-400 font-medium">
            {logs.length} log record(s)
          </span>
        </div>

        {banner && (
          <div
            className={clsx(
              'mx-6 mt-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-between border',
              banner.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-700'
            )}
          >
            <div className="flex items-center space-x-2">
              {banner.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              )}
              <span>{banner.text}</span>
            </div>
            <button type="button" onClick={() => setBanner(null)}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Split Body: Left list + Right inspector */}
        <div className="flex-1 flex overflow-hidden">
          {/* Left: Delivery Attempts List */}
          <div className="w-2/5 border-r border-slate-200 overflow-y-auto divide-y divide-slate-100">
            {loading ? (
              <div className="p-10 text-center text-xs text-slate-500">
                <RefreshCw className="w-5 h-5 animate-spin text-blue-600 mx-auto mb-2" />
                Loading logs...
              </div>
            ) : logs.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                <Clock className="w-6 h-6 text-slate-300 mx-auto mb-2" />
                No delivery logs match the current filter.
              </div>
            ) : (
              logs.map((log) => (
                <button
                  key={log.id}
                  type="button"
                  onClick={() => setSelectedLog(log)}
                  className={clsx(
                    'w-full text-left p-3.5 transition-colors space-y-1.5',
                    selectedLog?.id === log.id
                      ? 'bg-blue-50/70 border-l-4 border-l-blue-600'
                      : 'hover:bg-slate-50'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900 truncate">
                      {log.target?.name || 'Integration Target'}
                    </span>
                    <span
                      className={clsx(
                        'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border shrink-0',
                        statusPill(log.status)
                      )}
                    >
                      {statusLabel(log.status)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-[10px]">
                      {log.triggerType}
                    </span>
                    <span className="font-mono">
                      HTTP {log.responseStatus ?? '—'} · {log.latencyMs ?? 0}ms
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 flex items-center justify-between">
                    <span>{new Date(log.createdAt).toLocaleString()}</span>
                    {Array.isArray(log.batchSubmissionIds) && log.batchSubmissionIds.length > 0 && (
                      <span className="text-indigo-600 font-semibold">
                        Batch ({log.batchSubmissionIds.length})
                      </span>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Right: Selected Log Detail Inspector */}
          <div className="flex-1 overflow-y-auto p-6 space-y-5 bg-slate-50/40">
            {!selectedLog ? (
              <div className="h-full flex flex-col items-center justify-center text-xs text-slate-400">
                Select a delivery log entry to inspect its payload, status, and error details.
              </div>
            ) : (
              <>
                {/* Top Summary */}
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        {selectedLog.target?.name || 'Endpoint'}
                      </h3>
                      <p className="text-[11px] font-mono text-slate-500 break-all mt-0.5">
                        {selectedLog.target?.httpMethod || 'POST'} {selectedLog.target?.targetUrl}
                      </p>
                    </div>
                    {selectedLog.status !== 'success' && (
                      <button
                        type="button"
                        onClick={() => handleRetry(selectedLog.id)}
                        disabled={retryingId === selectedLog.id}
                        className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-semibold shrink-0"
                      >
                        <RotateCcw
                          className={clsx('w-3.5 h-3.5', retryingId === selectedLog.id && 'animate-spin')}
                        />
                        <span>Retry Now</span>
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-semibold">Status</span>
                      <span className="font-bold text-slate-900 uppercase">{statusLabel(selectedLog.status)}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-semibold">HTTP Code</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {selectedLog.responseStatus ?? 'N/A'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-semibold">Latency</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {selectedLog.latencyMs !== null ? `${selectedLog.latencyMs}ms` : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-semibold">Attempts</span>
                      <span className="font-semibold text-slate-900">{selectedLog.attempts}</span>
                    </div>
                  </div>
                </div>

                {/* Error Message */}
                {selectedLog.errorMessage && (
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs space-y-1">
                    <span className="font-bold uppercase text-[10px] tracking-wider block">Error Log</span>
                    <p className="font-mono text-[11px] break-words">{selectedLog.errorMessage}</p>
                  </div>
                )}

                {/* Report Attachments Summary */}
                {attachments.length > 0 && (
                  <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center space-x-1.5 text-xs font-bold text-indigo-950">
                      <Paperclip className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Attached Automated Reports ({attachments.length})</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {attachments.map((att: any, i: number) => (
                        <span
                          key={i}
                          className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-[11px] font-mono text-indigo-900"
                        >
                          <span className="uppercase font-bold text-indigo-600">{att.format}</span>
                          <span>{att.filename}</span>
                          <span className="text-slate-400">({att.sizeBytes}B)</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Request Payload */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Outbound Request Payload
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(JSON.stringify(selectedLog.requestPayload, null, 2), 'req-payload')
                      }
                      className="inline-flex items-center space-x-1 text-[11px] font-semibold text-blue-600 hover:text-blue-700"
                    >
                      {copiedKey === 'req-payload' ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span className="text-emerald-700">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copy JSON</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="bg-slate-900 text-emerald-300 p-4 rounded-xl font-mono text-[11px] overflow-x-auto max-h-72">
                    {JSON.stringify(selectedLog.requestPayload, null, 2)}
                  </pre>
                </div>

                {/* Response Body */}
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block mb-1.5">
                    Response Body
                  </span>
                  <pre className="bg-white border border-slate-200 text-slate-800 p-4 rounded-xl font-mono text-[11px] overflow-x-auto max-h-48">
                    {selectedLog.responseBody || '— (Empty response body) —'}
                  </pre>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
