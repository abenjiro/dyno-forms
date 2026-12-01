/**
 * Shared Outbound HTTP Client for Integration Testing & Production Dispatch
 * Enforces SSRF validation, decrypts/applies auth headers, and measures latency.
 */

import crypto from 'node:crypto';
import { validateUrlForSsrf } from '@/lib/ssrf';
import { IntegrationAuthType } from '@prisma/client';

export interface OutboundRequestOptions {
  targetUrl: string;
  httpMethod?: string;
  authType?: IntegrationAuthType | string;
  authSecret?: string | null;
  authHeaderKey?: string | null;
  customHeaders?: Record<string, string> | null;
  payload: any;
  timeoutMs?: number;
}

export interface OutboundResponseResult {
  success: boolean;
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
  ssrfBlocked?: boolean;
}

/**
 * Validates target URL against SSRF, builds authenticated headers (including HMAC-SHA256),
 * and executes the outbound HTTP request with timeout protection.
 */
export async function sendIntegrationHttpRequest(
  options: OutboundRequestOptions
): Promise<OutboundResponseResult> {
  const {
    targetUrl,
    httpMethod = 'POST',
    authType = 'none',
    authSecret,
    authHeaderKey,
    customHeaders,
    payload,
    timeoutMs = 8000,
  } = options;

  const method = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH'].includes(httpMethod.toUpperCase())
    ? httpMethod.toUpperCase()
    : 'POST';

  // 1. Validate URL against SSRF
  const ssrfCheck = validateUrlForSsrf(targetUrl, {
    allowLocal: process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEV_SSRF === 'true',
  });
  if (!ssrfCheck.allowed) {
    return {
      success: false,
      ssrfBlocked: true,
      request: {
        url: targetUrl,
        method,
        headers: {},
      },
      error: `SSRF Security Block: ${ssrfCheck.reason}`,
    };
  }

  // 2. Assemble Request Headers & Secret
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'DynoForms-Webhook-Dispatcher/1.0',
    ...(customHeaders || {}),
  };

  const maskedHeadersForDisplay: Record<string, string> = { ...headers };

  const payloadString =
    typeof payload === 'string' ? payload : JSON.stringify(payload);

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

  // 3. Execute Outbound HTTP Fetch with Latency Measurement
  const startTime = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(targetUrl, {
      method,
      headers,
      body: ['GET', 'HEAD'].includes(method) ? undefined : payloadString,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    const latencyMs = Date.now() - startTime;

    const resHeaders: Record<string, string> = {};
    res.headers.forEach((val, key) => {
      resHeaders[key] = val;
    });

    const textBody = await res.text();
    const bodySnippet =
      textBody.length > 2000 ? textBody.slice(0, 2000) + '... (truncated)' : textBody;

    let isJson = false;
    try {
      JSON.parse(textBody);
      isJson = true;
    } catch {
      isJson = false;
    }

    return {
      success: res.ok,
      request: {
        url: targetUrl,
        method,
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
      ...(res.ok ? {} : { error: `HTTP ${res.status} ${res.statusText}` }),
    };
  } catch (err: any) {
    clearTimeout(timeoutId);
    const latencyMs = Date.now() - startTime;

    return {
      success: false,
      request: {
        url: targetUrl,
        method,
        headers: maskedHeadersForDisplay,
      },
      error:
        err.name === 'AbortError'
          ? `Request timed out after ${timeoutMs}ms`
          : err.message || 'Network request failed',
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
