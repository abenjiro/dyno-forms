import { NextRequest, NextResponse } from 'next/server';
import { runDailyBatchAndRetries } from '@/lib/integrationDispatcher';

function isAuthorizedCron(request: NextRequest): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return true;

  const authHeader = request.headers.get('authorization');
  return authHeader === `Bearer ${cronSecret}`;
}

/**
 * POST /api/integrations/cron/daily
 * Executes scheduled End-of-Day (`batch_daily`) batch dispatches and processes
 * due exponential-backoff retries (`status = 'retrying'`).
 */
export async function POST(request: NextRequest) {
  try {
    if (!isAuthorizedCron(request)) {
      return NextResponse.json({ error: 'Unauthorized cron invocation' }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { hourUtc, ignoreHourFilter = false } = body;

    const result = await runDailyBatchAndRetries({
      hourUtc: hourUtc !== undefined ? Number(hourUtc) : undefined,
      ignoreHourFilter: Boolean(ignoreHourFilter),
    });

    const dailySucceeded = result.dailyBatches.filter((b) => b.status === 'success').length;
    const retriesSucceeded = result.retries.filter((r) => r.status === 'success').length;

    return NextResponse.json({
      success: true,
      summary: {
        dailyBatchesDispatched: result.dailyBatches.length,
        dailyBatchesSucceeded: dailySucceeded,
        retriesProcessed: result.retries.length,
        retriesSucceeded,
      },
      dailyBatches: result.dailyBatches,
      retries: result.retries,
    });
  } catch (err: any) {
    console.error('[IntegrationsCronAPI] POST failed:', err);
    return NextResponse.json(
      { error: err.message || 'Daily batch & retry cron execution failed' },
      { status: 500 }
    );
  }
}

/**
 * GET /api/integrations/cron/daily
 * Convenience trigger for Vercel/Kubernetes HTTP cron runners matching the current UTC hour.
 */
export async function GET(request: NextRequest) {
  try {
    if (!isAuthorizedCron(request)) {
      return NextResponse.json({ error: 'Unauthorized cron invocation' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const ignoreHourFilter = searchParams.get('ignoreHourFilter') === 'true';
    const hourParam = searchParams.get('hourUtc');

    const result = await runDailyBatchAndRetries({
      hourUtc: hourParam !== null ? Number(hourParam) : undefined,
      ignoreHourFilter,
    });

    return NextResponse.json({
      success: true,
      summary: {
        dailyBatchesDispatched: result.dailyBatches.length,
        dailyBatchesSucceeded: result.dailyBatches.filter((b) => b.status === 'success').length,
        retriesProcessed: result.retries.length,
        retriesSucceeded: result.retries.filter((r) => r.status === 'success').length,
      },
      dailyBatches: result.dailyBatches,
      retries: result.retries,
    });
  } catch (err: any) {
    console.error('[IntegrationsCronAPI] GET failed:', err);
    return NextResponse.json(
      { error: err.message || 'Daily batch & retry cron execution failed' },
      { status: 500 }
    );
  }
}
