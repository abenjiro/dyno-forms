import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { DeliveryStatus } from '@prisma/client';

const isUuid = (val: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

/**
 * GET /api/integrations/logs
 * Lists IntegrationDeliveryLog records with filtering by formId, targetId, submissionId, or status.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const orgId = searchParams.get('orgId');
    const formId = searchParams.get('formId');
    const targetId = searchParams.get('targetId');
    const submissionId = searchParams.get('submissionId');
    const status = searchParams.get('status') as DeliveryStatus | null;

    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '25', 10)));
    const skip = (page - 1) * limit;

    const where: any = {};

    if (orgId && isUuid(orgId)) {
      where.target = { orgId };
    }

    if (formId) {
      if (isUuid(formId)) {
        where.formId = formId;
      } else {
        const form = await prisma.form.findFirst({
          where: { slug: formId },
          select: { id: true },
        });
        if (!form) {
          return NextResponse.json({ error: 'Form not found' }, { status: 404 });
        }
        where.formId = form.id;
      }
    }

    if (targetId && isUuid(targetId)) {
      where.targetId = targetId;
    }

    if (submissionId && isUuid(submissionId)) {
      where.OR = [
        { submissionId },
        { batchSubmissionIds: { array_contains: [submissionId] } },
      ];
    }

    if (status && ['pending', 'success', 'failed', 'retrying'].includes(status)) {
      where.status = status;
    }

    const [logs, total] = await Promise.all([
      prisma.integrationDeliveryLog.findMany({
        where,
        include: {
          target: {
            select: {
              id: true,
              name: true,
              scope: true,
              targetUrl: true,
              httpMethod: true,
              triggerMode: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.integrationDeliveryLog.count({ where }),
    ]);

    return NextResponse.json({
      success: true,
      logs,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err: any) {
    console.error('[IntegrationLogsAPI] GET failed:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to fetch integration delivery logs' },
      { status: 500 }
    );
  }
}
