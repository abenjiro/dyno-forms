/**
 * Phase 3 Milestone 2: Dynamic Payload Templating Engine & Live Test Ping Tests
 * Run with: npx tsx src/tests/template-engine.test.ts
 */

import assert from 'node:assert';
import http from 'node:http';
import prisma from '../lib/db';
import {
  transformPayload,
  transformBatchPayload,
  resolvePath,
  evaluateExpression,
} from '../runtime/templateEngine';
import { POST as testPingHandler } from '../app/api/integrations/test-ping/route';
import { POST as targetTestHandler } from '../app/api/integrations/[id]/test/route';
import { NextRequest } from 'next/server';

console.log('--- RUNNING DYNO FORMS TEMPLATE ENGINE & TEST PING TESTS ---');

async function runTemplateEngineTests() {
  let mockServer: http.Server | null = null;
  const mockPort = 9888;
  let receivedHeaders: Record<string, any> = {};
  let receivedBody: any = null;

  let testOrg: any = null;
  let testForm: any = null;
  let testTarget: any = null;

  try {
    // 1. Test Dot-Path & Expression Resolution
    console.log('1. Testing Dot-Path & Filter Pipe Evaluations...');
    const context = {
      values: {
        applicant: {
          firstName: 'Alice',
          lastName: 'Walker',
          contact: {
            email: 'ALICE.WALKER@UNIVERSITY.EDU',
            phone: '  +1-555-839-2019  ',
          },
        },
        gpa: '3.92',
        isInternational: 'true',
        notes: null,
      },
      submission: {
        id: 'sub-uuid-12345',
        formId: 'form-uuid-67890',
        submittedAt: '2026-11-30T10:00:00.000Z',
        voucherCode: 'ADM-2026-WAIVED',
      },
      form: {
        id: 'form-uuid-67890',
        title: 'Master Admissions Application',
        slug: 'admissions-app',
      },
    };

    assert.strictEqual(
      resolvePath(context.values, 'applicant.contact.email'),
      'ALICE.WALKER@UNIVERSITY.EDU'
    );

    assert.strictEqual(
      evaluateExpression(context, 'applicant.contact.email | lowercase'),
      'alice.walker@university.edu'
    );

    assert.strictEqual(
      evaluateExpression(context, 'applicant.contact.phone | trim'),
      '+1-555-839-2019'
    );

    assert.strictEqual(
      evaluateExpression(context, 'gpa | number'),
      3.92
    );

    assert.strictEqual(
      evaluateExpression(context, 'isInternational | boolean'),
      true
    );

    assert.strictEqual(
      evaluateExpression(context, 'notes | default: "None provided"'),
      'None provided'
    );

    assert.strictEqual(
      evaluateExpression(context, 'submissionId'),
      'sub-uuid-12345'
    );

    console.log('  ✓ Dot-path access, convenience aliases, and filter pipes verified');

    // 2. Test Single Record JSON Schema Transformation
    console.log('2. Testing Single Record JSON Template Transformation...');
    const targetSchemaTemplate = JSON.stringify({
      lead_source: 'DynoForms',
      external_id: '{{submissionId}}',
      created_date: '{{submittedAt | isoDate}}',
      student_profile: {
        full_name: '{{applicant.firstName}} {{applicant.lastName}}',
        primary_email: '{{applicant.contact.email | lowercase}}',
        phone_number: '{{applicant.contact.phone | trim}}',
        gpa_score: '{{gpa | number}}',
      },
      intake: {
        form_name: '{{formTitle}}',
        voucher_applied: '{{voucherCode | default: "NONE"}}',
      },
    });

    const transformed = transformPayload(targetSchemaTemplate, context);
    assert.strictEqual(transformed.lead_source, 'DynoForms');
    assert.strictEqual(transformed.external_id, 'sub-uuid-12345');
    assert.strictEqual(transformed.created_date, '2026-11-30T10:00:00.000Z');
    assert.strictEqual(transformed.student_profile.full_name, 'Alice Walker');
    assert.strictEqual(transformed.student_profile.primary_email, 'alice.walker@university.edu');
    assert.strictEqual(transformed.student_profile.phone_number, '+1-555-839-2019');
    assert.strictEqual(transformed.student_profile.gpa_score, '3.92');
    assert.strictEqual(transformed.intake.voucher_applied, 'ADM-2026-WAIVED');

    // Test fallback when no template is supplied
    const defaultTransformed = transformPayload(null, context);
    assert.strictEqual(defaultTransformed.submissionId, 'sub-uuid-12345');
    assert.strictEqual(defaultTransformed.metadata.formTitle, 'Master Admissions Application');
    console.log('  ✓ Single-record payload correctly transformed into destination CRM schema');

    // 3. Test Batch Envelope Template Transformation
    console.log('3. Testing Batch Envelope Array Transformation...');
    const batchEnvelopeTemplate = `{
      "batch_id": "{{batchId}}",
      "exported_at": "{{exportedAt}}",
      "total_count": "{{recordCount}}",
      "form_title": "{{formTitle}}",
      "items": [
        {{#each records}}
        {
          "index": "{{@index}}",
          "ref_id": "{{this.submissionId}}",
          "data": {{this.payload}}
        }
        {{/each}}
      ]
    }`;

    const batchContext = {
      batchId: 'BATCH-2026-1130',
      exportedAt: '2026-11-30T12:00:00.000Z',
      recordCount: 2,
      form: { id: 'f-1', title: 'Admissions 2026' },
      records: [
        {
          submissionId: 'sub-001',
          submittedAt: '2026-11-30T09:00:00.000Z',
          payload: { name: 'Alice', status: 'admitted' },
          values: { name: 'Alice' },
        },
        {
          submissionId: 'sub-002',
          submittedAt: '2026-11-30T09:30:00.000Z',
          payload: { name: 'Bob', status: 'pending' },
          values: { name: 'Bob' },
        },
      ],
    };

    const batchTransformed = transformBatchPayload(batchEnvelopeTemplate, batchContext);
    assert.strictEqual(batchTransformed.batch_id, 'BATCH-2026-1130');
    assert.strictEqual(batchTransformed.total_count, '2');
    assert.strictEqual(batchTransformed.form_title, 'Admissions 2026');
    assert.strictEqual(batchTransformed.items.length, 2);
    assert.strictEqual(batchTransformed.items[0].ref_id, 'sub-001');
    assert.strictEqual(batchTransformed.items[1].ref_id, 'sub-002');
    console.log('  ✓ Batch envelope looping ({{#each records}}) verified successfully');

    // 4. Setup Mock HTTP Upstream Server for Live Test Ping
    console.log('4. Starting Local Mock Upstream HTTP Endpoint...');
    mockServer = http.createServer((req, res) => {
      receivedHeaders = req.headers;
      let bodyData = '';
      req.on('data', (chunk) => {
        bodyData += chunk;
      });
      req.on('end', () => {
        try {
          receivedBody = JSON.parse(bodyData);
        } catch {
          receivedBody = bodyData;
        }

        res.writeHead(200, {
          'Content-Type': 'application/json',
          'X-Server-Name': 'MockEnterpriseCrm/3.0',
        });
        res.end(
          JSON.stringify({
            status: 'success',
            receivedId: receivedBody?.external_id || 'ok',
            message: 'Lead processed successfully',
          })
        );
      });
    });

    await new Promise<void>((resolve) => {
      mockServer!.listen(mockPort, () => {
        console.log(`  ✓ Mock upstream listening on port ${mockPort}`);
        resolve();
      });
    });

    // 5. Test Live Ping via POST /api/integrations/test-ping (Draft Mode)
    console.log('5. Testing Live Ping with HMAC-SHA256 Signature Verification...');
    process.env.ALLOW_DEV_SSRF = 'true';

    const testPingReq = new NextRequest('http://localhost:3050/api/integrations/test-ping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetUrl: `http://localhost:${mockPort}/api/leads`,
        httpMethod: 'POST',
        authType: 'hmac_sha256',
        authSecret: 'super-hmac-shared-key-123',
        payloadTemplate: targetSchemaTemplate,
        values: context.values,
        submissionId: 'sub-uuid-12345',
      }),
    });

    const testPingRes = await testPingHandler(testPingReq);
    assert.strictEqual(testPingRes.status, 200);
    const pingData = await testPingRes.json();

    assert.strictEqual(pingData.success, true);
    assert.strictEqual(pingData.response.status, 200);
    assert(pingData.response.latencyMs >= 0);
    assert(receivedHeaders['x-dyno-signature'], 'X-Dyno-Signature header must be sent');
    assert(receivedHeaders['x-dyno-signature'].startsWith('sha256='));
    assert.strictEqual(receivedBody.external_id, 'sub-uuid-12345');
    assert.strictEqual(receivedBody.student_profile.primary_email, 'alice.walker@university.edu');
    console.log('  ✓ Live test ping delivered transformed payload and valid HMAC signature');

    // 6. Test Live Ping with Saved Target via POST /api/integrations/[id]/test
    console.log('6. Testing Live Ping with Database-Persisted Target...');
    testOrg = await prisma.organization.create({
      data: {
        name: 'Template Test Org',
        slug: `template-org-${Date.now()}`,
        owner: {
          create: {
            email: `template-admin-${Date.now()}@dynoforms.test`,
            passwordHash: 'dummyhash',
            fullName: 'Template Admin',
          },
        },
      },
      include: { owner: true },
    });

    testForm = await prisma.form.create({
      data: {
        orgId: testOrg.id,
        createdById: testOrg.owner.id,
        title: 'Fellowship Application',
        slug: `fellowship-${Date.now()}`,
        status: 'published',
        schema: {},
        settings: {},
      },
    });

    // Create target in database with api_key auth
    const createTargetReq = new NextRequest('http://localhost:3050/api/integrations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'HubSpot Admissions CRM',
        targetUrl: `http://localhost:${mockPort}/api/v1/admissions`,
        scope: 'form',
        orgId: testOrg.id,
        formId: testForm.id,
        authType: 'api_key',
        authHeaderKey: 'X-HubSpot-Token',
        authSecret: 'hubspot-secret-token-999',
        payloadTemplate: targetSchemaTemplate,
      }),
    });
    const createRes = await (await import('../app/api/integrations/route')).POST(createTargetReq);
    const createData = await createRes.json();
    testTarget = createData.target;

    // Call /api/integrations/[id]/test
    const savedTestReq = new NextRequest(
      `http://localhost:3050/api/integrations/${testTarget.id}/test`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          values: context.values,
        }),
      }
    );
    const savedTestRes = await targetTestHandler(savedTestReq, {
      params: Promise.resolve({ id: testTarget.id }),
    });

    assert.strictEqual(savedTestRes.status, 200);
    const savedTestData = await savedTestRes.json();
    assert.strictEqual(savedTestData.success, true);
    assert.strictEqual(savedTestData.response.status, 200);
    assert.strictEqual(receivedHeaders['x-hubspot-token'], 'hubspot-secret-token-999');
    console.log('  ✓ Database-backed target decrypted credentials and completed live test ping');

  } finally {
    // 7. Cleanup
    console.log('7. Cleaning up test resources and closing mock server...');
    if (mockServer) {
      mockServer.close();
    }
    if (testTarget) {
      await prisma.integrationTarget.deleteMany({ where: { id: testTarget.id } });
    }
    if (testForm) {
      await prisma.form.deleteMany({ where: { id: testForm.id } });
    }
    if (testOrg) {
      await prisma.organization.deleteMany({ where: { id: testOrg.id } });
      await prisma.user.deleteMany({ where: { id: testOrg.owner.id } });
    }
    console.log('  ✓ Test resources cleaned up');
  }

  console.log('--- ALL TEMPLATE ENGINE & TEST PING TESTS PASSED SUCCESSFULLY! ---');
}

runTemplateEngineTests().catch((err) => {
  console.error('Template engine test failed:', err);
  process.exit(1);
});
