import { NextRequest, NextResponse } from 'next/server';
import {
  dispatchSingleSubmissionManual,
  dispatchManualBatch,
  dispatchFormClosureIntegrations,
  retryDeliveryLog,
} from '@/lib/integrationDispatcher';
import { normalizeReportFormat } from '@/lib/reportGenerator';

const isUuid = (val: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

function summarizeOutcomes(outcomes: any[]) {
  const succeeded = outcomes.filter((o) => o.status === 'success').length;
  const failed = outcomes.length - succeeded;
  return {
    success: outcomes.length > 0 && failed === 0,
    dispatchedCount: outcomes.length,
    succeededCount: succeeded,
    failedCount: failed,
    outcomes,
  };
}

/**
 * POST /api/integrations/dispatch
 * Supports:
 * 1. Retrying a delivery log (`logId`)
 * 2. Manual single submission dispatch (`submissionId`, optional `targetId`)
 * 3. Manual batch dispatch (`formId`, `submissionIds[]`, optional `targetId`)
 * 4. Manual form-closure flush (`action: "close_flush"`, `formId`)
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      action,
      formId,
      submissionId,
      submissionIds,
      targetId,
      logId,
      triggerType,
      reportFormat,
    } = body;

    if (targetId && !isUuid(targetId)) {
      return NextResponse.json({ error: 'Invalid targetId format' }, { status: 400 });
    }

    // 1. Retry existing delivery log
    if (logId) {
      if (!isUuid(logId)) {
        return NextResponse.json({ error: 'Invalid logId format' }, { status: 400 });
      }
      const outcome = await retryDeliveryLog(logId);
      return NextResponse.json({
        success: outcome.status === 'success',
        outcome,
      });
    }

    // 2. Manual form-closure batch flush
    if (action === 'close_flush') {
      if (!formId || !isUuid(formId)) {
        return NextResponse.json({ error: 'A valid formId is required for close_flush' }, { status: 400 });
      }
      const outcomes = await dispatchFormClosureIntegrations(formId);
      return NextResponse.json(summarizeOutcomes(outcomes));
    }

    // 3. Manual multi-submission batch dispatch
    if (Array.isArray(submissionIds) && submissionIds.length > 0) {
      if (!formId || !isUuid(formId)) {
        return NextResponse.json(
          { error: 'A valid formId is required for batch dispatch' },
          { status: 400 }
        );
      }
      const validIds = submissionIds.filter((id: any) => typeof id === 'string' && isUuid(id));
      if (validIds.length === 0) {
        return NextResponse.json(
          { error: 'At least one valid UUID submissionId is required' },
          { status: 400 }
        );
      }

      const outcomes = await dispatchManualBatch({
        formId,
        submissionIds: validIds,
        targetId,
        triggerType: triggerType || 'manual_batch',
        reportFormat: reportFormat ? normalizeReportFormat(reportFormat) : undefined,
      });

      return NextResponse.json(summarizeOutcomes(outcomes));
    }

    // 4. Manual single submission dispatch
    if (!submissionId || !isUuid(submissionId)) {
      return NextResponse.json(
        { error: 'A valid submissionId, submissionIds[], or logId is required' },
        { status: 400 }
      );
    }

    const outcomes = await dispatchSingleSubmissionManual({
      submissionId,
      targetId,
      triggerType: triggerType || 'manual_single',
    });

    return NextResponse.json(summarizeOutcomes(outcomes));
  } catch (err: any) {
    console.error('[IntegrationsDispatchAPI] POST failed:', err);
    const status = err.message?.includes('not found') ? 404 : 500;
    return NextResponse.json(
      { error: err.message || 'Failed to execute integration dispatch' },
      { status }
    );
  }
}
