/**
 * Live Integration Test Dispatcher & Simulator
 * Executes test pings to external endpoints, measures latency, and inspects HTTP responses.
 */

import crypto from 'node:crypto';
import { validateUrlForSsrf } from '@/lib/ssrf';
import {
  transformPayload,
  transformBatchPayload,
  SubmissionTransformContext,
} from '@/runtime/templateEngine';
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

  // 2. Validate URL against SSRF
  const ssrfCheck = validateUrlForSsrf(targetUrl, {
    allowLocal: process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEV_SSRF === 'true',
  });
  if (!ssrfCheck.allowed) {
    return {
      success: false,
      transformedPayload,
      request: {
        url: targetUrl,
        method: httpMethod,
        headers: {},
      },
      error: `SSRF Security Block: ${ssrfCheck.reason}`,
    };
  }

  // 3. Assemble Request Headers & Secret
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'DynoForms-Webhook-Dispatcher/1.0',
    ...(customHeaders || {}),
  };

  const maskedHeadersForDisplay: Record<string, string> = { ...headers };

  const payloadString =
    typeof transformedPayload === 'string'
      ? transformedPayload
      : JSON.stringify(transformedPayload);

  if (authSecret && authType !== 'none') {
    switch (authType) {
      case 'api_key': {
        const headerKey = authHeaderKey || 'x-api-key';
        headers[headerKey] = authSecret;
        maskedHeadersForDisplay[headerKey] = '••••••••••••';
        break;
      }
      case 'bearer': {
        headers['Authorization'] = `Bearer ${authSecret}`;
        maskedHeadersForDisplay['Authorization'] = 'Bearer ••••••••••••';
        break;
      }
      case 'basic': {
        const encoded = authSecret.includes(':')
          ? Buffer.from(authSecret).toString('base64')
          : authSecret;
        headers['Authorization'] = `Basic ${encoded}`;
        maskedHeadersForDisplay['Authorization'] = 'Basic ••••••••••••';
        break;
      }
      case 'hmac_sha256': {
        const signature = crypto
          .createHmac('sha256', authSecret)
          .update(payloadString)
          .digest('hex');
        headers['X-Dyno-Signature'] = `sha256=${signature}`;
        maskedHeadersForDisplay['X-Dyno-Signature'] = `sha256=${signature}`;
        break;
      }
    }
  }

  // 4. Execute Outbound HTTP Fetch with Latency Measurement
  const startTime = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(targetUrl, {
      method: httpMethod.toUpperCase(),
      headers,
      body: ['GET', 'HEAD'].includes(httpMethod.toUpperCase()) ? undefined : payloadString,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    const latencyMs = Date.now() - startTime;

    const resHeaders: Record<string, string> = {};
    res.headers.forEach((val, key) => {
      resHeaders[key] = val;
    });

    const textBody = await res.text();
    const bodySnippet = textBody.length > 2000 ? textBody.slice(0, 2000) + '... (truncated)' : textBody;

    let isJson = false;
    try {
      JSON.parse(textBody);
      isJson = true;
    } catch {
      isJson = false;
    }

    return {
      success: res.ok,
      transformedPayload,
      request: {
        url: targetUrl,
        method: httpMethod.toUpperCase(),
        headers: maskedHeadersForDisplay,
      },
      response: {
        status: res.status,
        statusText: res.statusText,
        latencyMs,
        headers: resHeaders,
        bodySnippet,
        isJson,
      },
    };
  } catch (err: any) {
    clearTimeout(timeoutId);
    const latencyMs = Date.now() - startTime;

    return {
      success: false,
      transformedPayload,
      request: {
        url: targetUrl,
        method: httpMethod.toUpperCase(),
        headers: maskedHeadersForDisplay,
      },
      error: err.name === 'AbortError' ? `Request timed out after ${timeoutMs}ms` : err.message || 'Network request failed',
      response: {
        status: 0,
        statusText: 'Client Error / Timeout',
        latencyMs,
        headers: {},
        bodySnippet: '',
        isJson: false,
      },
    };
  }
}
