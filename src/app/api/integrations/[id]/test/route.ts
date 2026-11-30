import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { decryptPackedSecret } from '@/lib/secrets-vault';
import { executeTestPing } from '@/lib/integrationTester';

const isUuid = (val: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

/**
 * POST /api/integrations/[id]/test
 * Executes a live test ping for an existing saved integration target.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid integration target ID' }, { status: 400 });
    }

    const target = await prisma.integrationTarget.findUnique({
      where: { id },
      include: {
        form: true,
        group: true,
        organization: true,
      },
    });

    if (!target) {
      return NextResponse.json({ error: 'Integration target not found' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const {
      values: customValues,
      payloadTemplate: overrideTemplate,
      batchTemplate: overrideBatchTemplate,
      isBatch = false,
      submissionId,
    } = body;

    // Decrypt saved secret if present
    let decryptedSecret: string | null = null;
    if (target.authSecret) {
      try {
        decryptedSecret = decryptPackedSecret(target.authSecret);
      } catch (decErr) {
        console.warn('[IntegrationTestAPI] Failed to decrypt secret:', decErr);
      }
    }

    // Context setup
    let contextValues: Record<string, any> = customValues || {
      fullName: 'Alice Walker',
      email: 'alice.walker@university.edu',
      phone: '+1-555-839-2019',
      department: 'Computer Science',
      statementOfPurpose: 'Excited to contribute to machine learning research.',
    };

    let contextSubmission: any = {
      id: submissionId || 'sub_demo_test_123',
      formId: target.formId || target.form?.id || 'form_demo_test_456',
      submittedAt: new Date().toISOString(),
      formVersion: 1,
      paymentStatus: 'free',
      voucherCode: null,
    };

    if (submissionId && isUuid(submissionId)) {
      const dbSub = await prisma.submission.findUnique({
        where: { id: submissionId },
      });
      if (dbSub) {
        contextValues = (dbSub.data as Record<string, any>) || contextValues;
        contextSubmission = {
          id: dbSub.id,
          formId: dbSub.formId,
          submittedAt: dbSub.submittedAt.toISOString(),
          paymentStatus: dbSub.paymentStatus,
          voucherCode: dbSub.voucherCode,
        };
      }
    }

    const result = await executeTestPing({
      targetUrl: target.targetUrl,
      httpMethod: target.httpMethod,
      authType: target.authType,
      authSecret: decryptedSecret,
      authHeaderKey: target.authHeaderKey,
      customHeaders: target.customHeaders as Record<string, string> | null,
      payloadTemplate: overrideTemplate !== undefined ? overrideTemplate : target.payloadTemplate,
      batchTemplate: overrideBatchTemplate !== undefined ? overrideBatchTemplate : target.batchTemplate,
      isBatch: Boolean(isBatch),
      context: {
        values: contextValues,
        submission: contextSubmission,
        form: target.form || undefined,
        group: target.group || undefined,
        org: target.organization || undefined,
      },
    });

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('[IntegrationTestAPI] POST failed:', err);
    return NextResponse.json(
      { error: err.message || 'Integration test execution failed' },
      { status: 500 }
    );
  }
}
