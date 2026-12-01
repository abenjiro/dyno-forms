/**
 * Live Integration Test Dispatcher & Simulator
 * Executes test pings to external endpoints, measures latency, and inspects HTTP responses.
 */

import {
  transformPayload,
  transformBatchPayload,
  SubmissionTransformContext,
} from '@/runtime/templateEngine';
import { sendIntegrationHttpRequest } from '@/lib/integrationHttp';
import { IntegrationAuthType } from '@prisma/client';

export interface TestPingOptions {
  targetUrl: string;
  httpMethod?: string;
  authType?: IntegrationAuthType | string;
  authSecret?: string | null;
  authHeaderKey?: string | null;
  customHeaders?: Record<string, string> | null;
  payloadTemplate?: string | null;
  batchTemplate?: string | null;
  isBatch?: boolean;
  context?: SubmissionTransformContext;
  timeoutMs?: number;
}

export interface TestPingResult {
  success: boolean;
  transformedPayload: any;
  request: {
    url: string;
    method: string;
    headers: Record<string, string>;
  };
  response?: {
    status: number;
    statusText: string;
    latencyMs: number;
    headers: Record<string, string>;
    bodySnippet: string;
    isJson: boolean;
  };
  error?: string;
}

/**
 * Executes a simulated integration dispatch against an external target URL.
 */
export async function executeTestPing(options: TestPingOptions): Promise<TestPingResult> {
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
    context = {},
    timeoutMs = 8000,
  } = options;

  // 1. Transform Payload
  let transformedPayload: any;
  if (isBatch) {
    transformedPayload = transformBatchPayload(batchTemplate, {
      batchId: `batch_test_${Date.now()}`,
      exportedAt: new Date().toISOString(),
      recordCount: 1,
      form: context.form,
      group: context.group,
      org: context.org,
      records: [
        {
          submissionId: context.submission?.id || 'sub_test_mock_123',
          submittedAt: new Date().toISOString(),
          payload: transformPayload(payloadTemplate, context),
          values: context.values || {},
        },
      ],
    });
  } else {
    transformedPayload = transformPayload(payloadTemplate, context);
  }

  // 2. Execute Outbound HTTP Request via shared SSRF-guarded client
  const httpResult = await sendIntegrationHttpRequest({
    targetUrl,
    httpMethod,
    authType,
    authSecret,
    authHeaderKey,
    customHeaders,
    payload: transformedPayload,
    timeoutMs,
  });

  return {
    success: httpResult.success,
    transformedPayload,
    request: httpResult.request,
    response: httpResult.response,
    ...(httpResult.error && !httpResult.response?.status ? { error: httpResult.error } : {}),
  };
}
