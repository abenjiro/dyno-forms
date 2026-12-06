import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import {
  generateSubmissionReport,
  normalizeReportFormat,
  ReportFormat,
} from '@/lib/reportGenerator';

const isUuid = (val: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const normalized = normalizeReportFormat(searchParams.get('format') || 'csv');
    const format: ReportFormat =
      normalized === 'csv' || normalized === 'xls' || normalized === 'json'
        ? normalized
        : 'csv';

    // 1. Fetch form
    const form = isUuid(id)
      ? await prisma.form.findUnique({ where: { id } })
      : await prisma.form.findFirst({ where: { slug: id } });

    if (!form) {
      return NextResponse.json({ error: 'Form not found' }, { status: 404 });
    }

    // Verify tenant authorization
    const hasOrgAccess = user.organizations.some((o) => o.id === form.orgId);
    if (!hasOrgAccess && user.role !== 'superadmin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    // 2. Fetch all submissions
    const submissions = await prisma.submission.findMany({
      where: { formId: form.id },
      orderBy: { submittedAt: 'desc' },
      include: {
        submitter: {
          select: {
            email: true,
            fullName: true,
          },
        },
      },
    });

    // 3. Generate requested report format
    const report = generateSubmissionReport({
      form: {
        id: form.id,
        title: form.title,
        slug: form.slug,
        status: form.status,
        currentVersion: form.currentVersion,
        schema: form.schema,
      },
      submissions,
      format,
    });

    return new NextResponse(report.content, {
      status: 200,
      headers: {
        'Content-Type': report.mimeType,
        'Content-Disposition': `attachment; filename="${report.filename}"`,
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (err: any) {
    console.error('[SubmissionsExportAPI] GET failed:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to export submissions' },
      { status: 500 }
    );
  }
}
