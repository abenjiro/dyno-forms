import { NextRequest, NextResponse } from 'next/server';
import {
  dispatchSingleSubmissionManual,
  retryDeliveryLog,
} from '@/lib/integrationDispatcher';

const isUuid = (val: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

/**
 * POST /api/integrations/dispatch
 * Triggers manual single-submission dispatch or retries an existing delivery log.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { submissionId, targetId, logId, triggerType } = body;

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

    // 2. Manual single submission dispatch
    if (!submissionId || !isUuid(submissionId)) {
      return NextResponse.json(
        { error: 'A valid submissionId (or logId) is required' },
        { status: 400 }
      );
    }

    if (targetId && !isUuid(targetId)) {
      return NextResponse.json({ error: 'Invalid targetId format' }, { status: 400 });
    }

    const outcomes = await dispatchSingleSubmissionManual({
      submissionId,
      targetId,
      triggerType: triggerType || 'manual_single',
    });

    const succeeded = outcomes.filter((o) => o.status === 'success').length;
    const failed = outcomes.length - succeeded;

    return NextResponse.json({
      success: outcomes.length > 0 && failed === 0,
      dispatchedCount: outcomes.length,
      succeededCount: succeeded,
      failedCount: failed,
      outcomes,
    });
  } catch (err: any) {
    console.error('[IntegrationsDispatchAPI] POST failed:', err);
    const status = err.message?.includes('not found') ? 404 : 500;
    return NextResponse.json(
      { error: err.message || 'Failed to execute integration dispatch' },
      { status }
    );
  }
}
