import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { executeTestPing } from '@/lib/integrationTester';

const isUuid = (val: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

/**
 * POST /api/integrations/test-ping
 * Simulates a test ping using in-memory / draft target configuration.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const {
      targetUrl,
      httpMethod = 'POST',
      authType = 'none',
      authSecret,
      authHeaderKey,
      customHeaders,
      payloadTemplate,
      batchTemplate,
      isBatch = false,
      submissionId,
      formId,
      values: customValues,
    } = body;

    if (!targetUrl || typeof targetUrl !== 'string') {
      return NextResponse.json(
        { error: 'Target URL is required for test ping' },
        { status: 400 }
      );
    }

    // Prepare context
    let contextValues: Record<string, any> = customValues || {
      fullName: 'Alice Walker',
      email: 'alice.walker@university.edu',
      phone: '+1-555-839-2019',
      department: 'Computer Science',
      statementOfPurpose: 'Excited to contribute to machine learning research.',
    };

    let contextSubmission: any = {
      id: submissionId || 'sub_demo_test_123',
      formId: formId || 'form_demo_test_456',
      submittedAt: new Date().toISOString(),
      formVersion: 1,
      paymentStatus: 'free',
      voucherCode: null,
    };

    let contextForm: any = {
      id: formId || 'form_demo_test_456',
      title: 'Demo Test Form',
      slug: 'demo-test-form',
    };

    // If an actual submission ID was provided, pull it from database
    if (submissionId && isUuid(submissionId)) {
      const dbSub = await prisma.submission.findUnique({
        where: { id: submissionId },
        include: { form: true },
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
        contextForm = {
          id: dbSub.form.id,
          title: dbSub.form.title,
          slug: dbSub.form.slug,
        };
      }
    }

    const result = await executeTestPing({
      targetUrl,
      httpMethod,
      authType,
      authSecret,
      authHeaderKey,
      customHeaders,
      payloadTemplate,
      batchTemplate,
      isBatch: Boolean(isBatch),
      context: {
        values: contextValues,
        submission: contextSubmission,
        form: contextForm,
      },
    });

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('[TestPingAPI] POST failed:', err);
    return NextResponse.json(
      { error: err.message || 'Test ping execution failed' },
      { status: 500 }
    );
  }
}
