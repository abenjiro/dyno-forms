/**
 * Phase 3 Milestone 5: Automated Batch Reports (CSV/Excel/JSON),
 * Submission Logs Enrichment & Effective Target Resolution Tests
 * Run with: npx tsx src/tests/integration-reports.test.ts
 */

import assert from 'node:assert';
import http from 'node:http';
import prisma from '../lib/db';
import {
  generateSubmissionReport,
  generateBatchReportAttachments,
  normalizeReportFormat,
} from '../lib/reportGenerator';
import {
  GET as listIntegrationsHandler,
  POST as createIntegrationHandler,
} from '../app/api/integrations/route';
import { POST as submitFormHandler } from '../app/api/forms/submit/route';
import { POST as dispatchHandler } from '../app/api/integrations/dispatch/route';
import { GET as listLogsHandler } from '../app/api/integrations/logs/route';
import { NextRequest } from 'next/server';

console.log('--- RUNNING DYNO FORMS MILESTONE 5 REPORTS & LOGS TESTS ---');

async function runReportsTests() {
  let mockServer: http.Server | null = null;
  const mockPort = 9891;
  const receivedRequests: Array<{
    path: string;
    headers: http.IncomingHttpHeaders;
    body: any;
  }> = [];

  let testOrg: any = null;
  let testForm: any = null;

  try {
    process.env.ALLOW_DEV_SSRF = 'true';

    // 1. Unit tests for Report Generator (CSV, Excel .xls, JSON)
    console.log('1. Testing CSV, Excel (.xls), and JSON Report Generation...');
    assert.strictEqual(normalizeReportFormat('excel'), 'xls');
    assert.strictEqual(normalizeReportFormat('XLSX'), 'xls');
    assert.strictEqual(normalizeReportFormat('all'), 'all');
    assert.strictEqual(normalizeReportFormat('unknown'), 'none');

    const sampleForm = {
      id: 'form-123',
      title: 'Fellowship Intake',
      slug: 'fellowship-intake',
      status: 'published',
      currentVersion: 2,
      schema: {
        id: 'form-123',
        title: 'Fellowship Intake',
        root: {
          id: 'root',
          type: 'canvas',
          name: 'canvas',
          isContainer: true,
          children: [
            { id: 'f1', type: 'text', name: 'fullName', label: 'Full Name', isContainer: false },
            { id: 'f2', type: 'text', name: 'email', label: 'Email Address', isContainer: false },
          ],
        },
      },
    };

    const sampleSubs = [
      {
        id: 'sub-1',
        submittedAt: '2026-12-01T10:00:00.000Z',
        paymentStatus: 'paid',
        voucherCode: null,
        ipHash: 'hash1',
        submitter: { email: 'ada@example.com', fullName: 'Ada Lovelace' },
        data: { fullName: 'Ada Lovelace', email: 'ada@example.com', note: 'Quoted "yes"' },
      },
      {
        id: 'sub-2',
        submittedAt: '2026-12-01T11:00:00.000Z',
        paymentStatus: 'voucher_waived',
        voucherCode: 'SCHOLAR-100',
        ipHash: 'hash2',
        submitter: null,
        data: { fullName: 'Alan <Turing>', email: 'alan@example.com' },
      },
    ];

    const csvReport = generateSubmissionReport({
      form: sampleForm,
      submissions: sampleSubs,
      format: 'csv',
    });
    assert.strictEqual(csvReport.format, 'csv');
    assert(csvReport.filename.endsWith('.csv'));
    assert(csvReport.content.includes('"Full Name","Email Address"'));
    assert(csvReport.content.includes('"Ada Lovelace"'));
    assert(csvReport.content.includes('"Quoted ""yes"""'));

    const xlsReport = generateSubmissionReport({
      form: sampleForm,
      submissions: sampleSubs,
      format: 'xls',
    });
    assert.strictEqual(xlsReport.format, 'xls');
    assert(xlsReport.filename.endsWith('.xls'));
    assert(xlsReport.content.includes('<Worksheet ss:Name="Summary">'));
    assert(xlsReport.content.includes('<Worksheet ss:Name="Submissions">'));
    assert(xlsReport.content.includes('Alan &lt;Turing&gt;'));

    const jsonReport = generateSubmissionReport({
      form: sampleForm,
      submissions: sampleSubs,
      format: 'json',
    });
    assert.strictEqual(jsonReport.format, 'json');
    assert(jsonReport.filename.endsWith('.json'));
    const parsedDigest = JSON.parse(jsonReport.content);
    assert.strictEqual(parsedDigest.summary.totalRecords, 2);
    assert.strictEqual(parsedDigest.summary.paidCount, 1);
    assert.strictEqual(parsedDigest.summary.voucherWaivedCount, 1);
    assert.strictEqual(parsedDigest.records.length, 2);

    const allAttachments = generateBatchReportAttachments({
      form: sampleForm,
      submissions: sampleSubs,
      reportFormat: 'all',
      batchId: 'batch_abc',
    });
    assert.strictEqual(allAttachments.length, 3);
    console.log('  ✓ CSV, Excel (.xls), and JSON report generation verified');

    // 2. Start Mock HTTP Server
    console.log('2. Starting Mock Receiver Server...');
    mockServer = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        let parsed: any = raw;
        try {
          parsed = JSON.parse(raw);
        } catch {
          // raw
        }
        receivedRequests.push({
          path: req.url || '/',
          headers: req.headers,
          body: parsed,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => {
      mockServer!.listen(mockPort, () => resolve());
    });
    console.log(`  ✓ Mock server listening on port ${mockPort}`);

    // 3. Setup Org, Form, Targets (one active with X-Dyno-Report-Format: xls, one paused)
    console.log('3. Setting up Organization, Form, and Targets...');
    testOrg = await prisma.organization.create({
      data: {
        name: 'Milestone 5 Reports Org',
        slug: `m5-org-${Date.now()}`,
        owner: {
          create: {
            email: `m5-admin-${Date.now()}@dynoforms.test`,
            passwordHash: 'dummyhash',
            fullName: 'M5 Admin',
          },
        },
      },
      include: { owner: true },
    });

    testForm = await prisma.form.create({
      data: {
        orgId: testOrg.id,
        createdById: testOrg.owner.id,
        title: 'Grant Reporting Form',
        slug: `grant-report-${Date.now()}`,
        status: 'published',
        schema: sampleForm.schema as any,
        settings: {},
      },
    });

    const createTarget = async (payload: Record<string, any>) => {
      const req = new NextRequest('http://localhost:3050/api/integrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const res = await createIntegrationHandler(req);
      assert.strictEqual(res.status, 201);
      return (await res.json()).target;
    };

    const xlsTarget = await createTarget({
      name: 'Configured Excel Batch Target',
      targetUrl: `http://localhost:${mockPort}/batch-xls`,
      scope: 'form',
      orgId: testOrg.id,
      formId: testForm.id,
      triggerMode: 'manual_only',
      customHeaders: {
        'X-Dyno-Report-Format': 'xls',
        'X-Custom-Partner': 'grant-portal',
      },
    });

    const pausedTarget = await createTarget({
      name: 'Paused Global Target',
      targetUrl: `http://localhost:${mockPort}/paused`,
      scope: 'global',
      orgId: testOrg.id,
      triggerMode: 'manual_only',
      isActive: false,
    });

    // Verify includeInactive=true returns paused targets while default effective=true omits them
    const effActiveRes = await listIntegrationsHandler(
      new NextRequest(`http://localhost:3050/api/integrations?formId=${testForm.id}&effective=true`)
    );
    const effActiveData = await effActiveRes.json();
    assert.strictEqual(effActiveData.targets.length, 1);

    const effAllRes = await listIntegrationsHandler(
      new NextRequest(
        `http://localhost:3050/api/integrations?formId=${testForm.id}&effective=true&includeInactive=true`
      )
    );
    const effAllData = await effAllRes.json();
    assert.strictEqual(effAllData.targets.length, 2);
    assert(effAllData.targets.some((t: any) => t.id === pausedTarget.id));
    console.log('  ✓ Target creation and includeInactive resolution verified');

    // 4. Create 2 submissions & dispatch batch with attached reports
    console.log('4. Submitting responses and dispatching batch with attached reports...');
    const submitOne = async (fullName: string, email: string) => {
      const req = new NextRequest('http://localhost:3050/api/forms/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ formId: testForm.id, data: { fullName, email } }),
      });
      const res = await submitFormHandler(req);
      assert.strictEqual(res.status, 200);
      return (await res.json()).submissionId as string;
    };

    const sub1Id = await submitOne('Grace Hopper', 'grace@navy.mil');
    const sub2Id = await submitOne('Katherine Johnson', 'katherine@nasa.gov');

    // Dispatch using target's configured X-Dyno-Report-Format ('xls')
    const xlsDispatchRes = await dispatchHandler(
      new NextRequest('http://localhost:3050/api/integrations/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          formId: testForm.id,
          submissionIds: [sub1Id, sub2Id],
          targetId: xlsTarget.id,
        }),
      })
    );
    assert.strictEqual(xlsDispatchRes.status, 200);
    const xlsDispatchData = await xlsDispatchRes.json();
    assert.strictEqual(xlsDispatchData.success, true);

    const xlsReq = receivedRequests.find((r) => r.path === '/batch-xls');
    assert(xlsReq, 'Excel batch endpoint must receive request');
    assert.strictEqual(xlsReq!.headers['x-custom-partner'], 'grant-portal');
    assert.strictEqual(
      xlsReq!.headers['x-dyno-report-format'],
      undefined,
      'Internal X-Dyno-Report-Format config header must not be sent outbound'
    );
    assert.strictEqual(xlsReq!.body.attachments.length, 1);
    assert.strictEqual(xlsReq!.body.attachments[0].format, 'xls');
    const decodedXls = Buffer.from(xlsReq!.body.attachments[0].contentBase64, 'base64').toString('utf8');
    assert(decodedXls.includes('Grace Hopper'));
    assert(decodedXls.includes('Katherine Johnson'));

    // Dispatch with explicit reportFormat: 'all' override
    const allDispatchRes = await dispatchHandler(
      new NextRequest('http://localhost:3050/api/integrations/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          formId: testForm.id,
          submissionIds: [sub1Id, sub2Id],
          targetId: xlsTarget.id,
          reportFormat: 'all',
        }),
      })
    );
    assert.strictEqual(allDispatchRes.status, 200);
    const allReq = receivedRequests.filter((r) => r.path === '/batch-xls')[1];
    assert.strictEqual(allReq.body.attachments.length, 3);
    assert.deepStrictEqual(
      allReq.body.attachments.map((a: any) => a.format),
      ['csv', 'xls', 'json']
    );
    console.log('  ✓ Batch dispatches attached CSV/Excel/JSON reports cleanly');

    // 5. Verify GET /api/integrations/logs?submissionId=... finds batch logs via batchSubmissionIds
    console.log('5. Verifying batch submission log lookup by submissionId and orgId...');
    const subLogsRes = await listLogsHandler(
      new NextRequest(
        `http://localhost:3050/api/integrations/logs?formId=${testForm.id}&submissionId=${sub1Id}`
      )
    );
    assert.strictEqual(subLogsRes.status, 200);
    const subLogsData = await subLogsRes.json();
    assert.strictEqual(subLogsData.logs.length, 2);

    const orgLogsRes = await listLogsHandler(
      new NextRequest(`http://localhost:3050/api/integrations/logs?orgId=${testOrg.id}`)
    );
    assert.strictEqual(orgLogsRes.status, 200);
    const orgLogsData = await orgLogsRes.json();
    assert.strictEqual(orgLogsData.logs.length, 2);
    console.log('  ✓ Submission-level and org-level delivery log queries verified');
  } finally {
    console.log('6. Cleaning up Milestone 5 test resources...');
    if (mockServer) {
      mockServer.close();
    }
    if (testForm) {
      await prisma.integrationDeliveryLog.deleteMany({ where: { formId: testForm.id } });
      await prisma.integrationTarget.deleteMany({ where: { formId: testForm.id } });
      await prisma.submission.deleteMany({ where: { formId: testForm.id } });
      await prisma.form.deleteMany({ where: { id: testForm.id } });
    }
    if (testOrg) {
      await prisma.integrationTarget.deleteMany({ where: { orgId: testOrg.id } });
      await prisma.organization.deleteMany({ where: { id: testOrg.id } });
      await prisma.user.deleteMany({ where: { id: testOrg.owner.id } });
    }
    console.log('  ✓ Test resources cleaned up');
  }

  console.log('--- ALL MILESTONE 5 REPORTS & LOGS TESTS PASSED SUCCESSFULLY! ---');
}

runReportsTests().catch((err) => {
  console.error('Milestone 5 test failed:', err);
  process.exit(1);
});
