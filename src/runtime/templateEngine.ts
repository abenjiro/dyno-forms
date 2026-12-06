/**
 * Zero-Code Dynamic Payload Templating Engine
 * Transforms form responses and submission metadata into arbitrary destination schemas.
 * Supports variable interpolation, dot paths, filter pipes, and batch array envelopes.
 */

export interface SubmissionTransformContext {
  values?: Record<string, any>;
  submission?: {
    id: string;
    formId: string;
    formVersion?: number;
    submittedAt?: string | Date;
    paymentStatus?: string;
    voucherCode?: string | null;
    ipHash?: string | null;
    userAgent?: string | null;
    [key: string]: any;
  };
  form?: {
    id: string;
    title?: string;
    slug?: string;
    [key: string]: any;
  };
  group?: {
    id?: string | null;
    name?: string | null;
    slug?: string | null;
    [key: string]: any;
  };
  org?: {
    id: string;
    name?: string | null;
    slug?: string | null;
    [key: string]: any;
  };
  [key: string]: any;
}

export interface BatchReportAttachment {
  format: 'csv' | 'xls' | 'json';
  filename: string;
  mimeType: string;
  content: string;
  base64: string;
  sizeBytes: number;
}

export interface BatchTransformContext {
  batchId: string;
  exportedAt: string;
  recordCount: number;
  form?: Record<string, any>;
  group?: Record<string, any>;
  org?: Record<string, any>;
  records: Array<{
    submissionId: string;
    submittedAt: string;
    payload: any;
    values: Record<string, any>;
  }>;
  reportAttachments?: BatchReportAttachment[];
}

/**
 * Safely resolves nested property paths (e.g. "applicant.address.city" or "0.name")
 */
export function resolvePath(obj: any, path: string): any {
  if (obj === null || obj === undefined || !path) {
    return undefined;
  }

  const parts = path.split('.').map((p) => p.trim());
  let current = obj;

  for (const part of parts) {
    if (current === null || current === undefined) {
      return undefined;
    }
    current = current[part];
  }

  return current;
}

/**
 * Resolves a variable name against context with automatic fallback resolution:
 * 1. Checks direct property in context (e.g. context[name])
 * 2. Checks inside context.values (e.g. context.values[name])
 * 3. Checks inside context.submission (e.g. context.submission[name])
 * 4. Checks common aliases (e.g. "submissionId" -> context.submission?.id, "formTitle" -> context.form?.title)
 */
export function resolveVariable(context: SubmissionTransformContext, varPath: string): any {
  // 1. Direct path in root context
  let val = resolvePath(context, varPath);
  if (val !== undefined) return val;

  // 2. Direct path in context.values
  if (context.values) {
    val = resolvePath(context.values, varPath);
    if (val !== undefined) return val;
  }

  // 3. Direct path in context.submission
  if (context.submission) {
    val = resolvePath(context.submission, varPath);
    if (val !== undefined) return val;
  }

  // 4. Common convenience aliases
  switch (varPath) {
    case 'submissionId':
      return context.submission?.id;
    case 'submittedAt':
      return context.submission?.submittedAt instanceof Date
        ? context.submission.submittedAt.toISOString()
        : context.submission?.submittedAt;
    case 'formId':
      return context.form?.id || context.submission?.formId;
    case 'formTitle':
      return context.form?.title;
    case 'formSlug':
      return context.form?.slug;
    case 'groupId':
      return context.group?.id;
    case 'groupName':
      return context.group?.name;
    case 'orgId':
      return context.org?.id;
    case 'orgName':
      return context.org?.name;
    case 'voucherCode':
      return context.submission?.voucherCode;
    case 'paymentStatus':
      return context.submission?.paymentStatus;
    default:
      return undefined;
  }
}

/**
 * Applies a filter pipe (e.g. "lowercase", "default: 'N/A'", "isoDate")
 */
export function applyFilter(value: any, filterExpr: string): any {
  const colonIdx = filterExpr.indexOf(':');
  let filterName = filterExpr.trim();
  let filterArg: string | undefined = undefined;

  if (colonIdx !== -1) {
    filterName = filterExpr.slice(0, colonIdx).trim().toLowerCase();
    filterArg = filterExpr.slice(colonIdx + 1).trim();
    // Strip surrounding quotes from argument if present
    if (
      (filterArg.startsWith('"') && filterArg.endsWith('"')) ||
      (filterArg.startsWith("'") && filterArg.endsWith("'"))
    ) {
      filterArg = filterArg.slice(1, -1);
    }
  } else {
    filterName = filterName.toLowerCase();
  }

  switch (filterName) {
    case 'lowercase':
    case 'lower':
      return value !== null && value !== undefined ? String(value).toLowerCase() : value;

    case 'uppercase':
    case 'upper':
      return value !== null && value !== undefined ? String(value).toUpperCase() : value;

    case 'trim':
      return value !== null && value !== undefined ? String(value).trim() : value;

    case 'default':
      if (value === null || value === undefined || value === '') {
        // Parse literal types if applicable
        if (filterArg === 'true') return true;
        if (filterArg === 'false') return false;
        if (filterArg === 'null') return null;
        if (filterArg !== undefined && !isNaN(Number(filterArg)) && filterArg !== '') {
          return Number(filterArg);
        }
        return filterArg !== undefined ? filterArg : '';
      }
      return value;

    case 'isodate':
    case 'date':
      if (!value) return null;
      try {
        const d = new Date(value);
        return isNaN(d.getTime()) ? value : d.toISOString();
      } catch {
        return value;
      }

    case 'timestamp':
    case 'epoch':
      if (!value) return null;
      try {
        const d = new Date(value);
        return isNaN(d.getTime()) ? value : d.getTime();
      } catch {
        return value;
      }

    case 'number':
      if (value === null || value === undefined || value === '') return null;
      const num = Number(value);
      return isNaN(num) ? value : num;

    case 'boolean':
    case 'bool':
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === 1 || value === '1') return true;
      if (value === 'false' || value === 0 || value === '0') return false;
      return Boolean(value);

    case 'json':
      return JSON.stringify(value);

    default:
      return value;
  }
}

/**
 * Evaluates an expression like "email | lowercase" or "status | default: 'pending'"
 */
export function evaluateExpression(context: any, expr: string): any {
  const parts = expr.split('|').map((p) => p.trim());
  const varName = parts[0];
  let val: any;

  if (varName === 'this') {
    val = context;
  } else if (varName.startsWith('this.')) {
    val = resolvePath(context, varName.slice(5));
  } else {
    val = resolveVariable(context, varName);
  }

  // Apply sequential pipes
  for (let i = 1; i < parts.length; i++) {
    val = applyFilter(val, parts[i]);
  }

  return val;
}

/**
 * Transforms a template string against a single submission context.
 * Returns parsed JSON object if template is JSON, or string if raw text.
 */
export function transformPayload(
  template: string | null | undefined,
  context: SubmissionTransformContext
): any {
  // If no template provided, default to standard normalized JSON payload
  if (!template || !template.trim()) {
    return {
      submissionId: context.submission?.id || null,
      formId: context.form?.id || context.submission?.formId || null,
      submittedAt: context.submission?.submittedAt
        ? new Date(context.submission.submittedAt).toISOString()
        : new Date().toISOString(),
      values: context.values || {},
      metadata: {
        formTitle: context.form?.title || null,
        voucherCode: context.submission?.voucherCode || null,
        paymentStatus: context.submission?.paymentStatus || 'free',
      },
    };
  }

  const rawTemplate = template.trim();

  // 1. Process Handlebars-style variable replacements: {{var | pipe}}
  const renderedString = rawTemplate.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_match, expr) => {
    const val = evaluateExpression(context, expr);

    if (val === null || val === undefined) {
      return '';
    }

    if (typeof val === 'object') {
      return JSON.stringify(val);
    }

    return String(val);
  });

  // 2. Attempt parsing as JSON
  try {
    return JSON.parse(renderedString);
  } catch (_jsonErr) {
    // If not valid JSON, check if it was intended as JSON with unquoted strings
    // or return the raw string as text payload
    return renderedString;
  }
}

/**
 * Transforms a batch envelope template against a list of records.
 * Supports `{{#each records}} ... {{/each}}` block repetition.
 */
export function transformBatchPayload(
  batchTemplate: string | null | undefined,
  batchContext: BatchTransformContext
): any {
  const { batchId, exportedAt, recordCount, records, form, group, org, reportAttachments } = batchContext;

  // Default envelope if no batchTemplate specified
  if (!batchTemplate || !batchTemplate.trim()) {
    return {
      batchId,
      exportedAt,
      recordCount,
      formId: form?.id || null,
      records: records.map((r) => r.payload),
      ...(reportAttachments && reportAttachments.length > 0
        ? {
            attachments: reportAttachments.map((att) => ({
              format: att.format,
              filename: att.filename,
              mimeType: att.mimeType,
              sizeBytes: att.sizeBytes,
              encoding: 'base64',
              contentBase64: att.base64,
              ...(att.format === 'json' && (() => {
                try {
                  return { digest: JSON.parse(att.content) };
                } catch {
                  return {};
                }
              })()),
            })),
          }
        : {}),
    };
  }

  let rendered = batchTemplate.trim();

  // 1. Process `{{#each records}} ... {{/each}}` block (tolerant of JSON array quotes)
  const eachRegex = /(?:"\s*)?\{\{#each\s+records\s*\}\}(?:\s*"\s*,?)?([\s\S]*?)(?:,?\s*"\s*)?\{\{\/each\}\}(?:\s*")?/g;

  rendered = rendered.replace(eachRegex, (_match, innerBlock: string) => {
    return records
      .map((recordItem, idx) => {
        let blockStr = innerBlock;

        // Replace `{{@index}}`
        blockStr = blockStr.replace(/\{\{\s*@index\s*\}\}/g, String(idx));
        blockStr = blockStr.replace(/\{\{\s*@first\s*\}\}/g, String(idx === 0));
        blockStr = blockStr.replace(/\{\{\s*@last\s*\}\}/g, String(idx === records.length - 1));

        // Replace `{{this.field}}` or direct variables
        blockStr = blockStr.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_m, expr) => {
          const trimmed = expr.trim();

          if (trimmed.startsWith('this.')) {
            const subPath = trimmed.slice(5);
            const val = resolvePath(recordItem, subPath);
            return val !== undefined ? (typeof val === 'object' ? JSON.stringify(val) : String(val)) : '';
          }

          if (trimmed === 'this.payload') {
            return JSON.stringify(recordItem.payload);
          }

          if (trimmed === 'this.values') {
            return JSON.stringify(recordItem.values);
          }

          // Evaluate with record as context
          const evalVal = evaluateExpression(
            { ...recordItem, values: recordItem.values, submission: { id: recordItem.submissionId, submittedAt: recordItem.submittedAt } },
            trimmed
          );

          return evalVal !== undefined ? (typeof evalVal === 'object' ? JSON.stringify(evalVal) : String(evalVal)) : '';
        });

        return blockStr;
      })
      .join(',\n');
  });

  // 2. Replace top-level batch envelope variables
  rendered = rendered.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_match, expr) => {
    const trimmed = expr.trim();
    const findAtt = (fmt: 'csv' | 'xls' | 'json') =>
      reportAttachments?.find((a) => a.format === fmt);

    switch (trimmed) {
      case 'batchId':
        return batchId;
      case 'exportedAt':
        return exportedAt;
      case 'recordCount':
      case 'total_records':
      case 'totalRecords':
      case 'count':
        return String(recordCount);
      case 'formId':
        return form?.id || '';
      case 'formTitle':
        return form?.title || '';
      case 'groupName':
        return group?.name || '';
      case 'orgName':
        return org?.name || '';
      case 'reportCsv':
        return findAtt('csv')?.base64 || '';
      case 'reportXls':
        return findAtt('xls')?.base64 || '';
      case 'reportJson':
        return findAtt('json')?.content || '';
      case 'reportAttachments':
        return JSON.stringify(
          (reportAttachments || []).map((att) => ({
            format: att.format,
            filename: att.filename,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            encoding: 'base64',
            contentBase64: att.base64,
          }))
        );
      default:
        const val = resolvePath(batchContext, trimmed);
        return val !== undefined ? String(val) : '';
    }
  });

  // 3. Attempt JSON parse
  try {
    return JSON.parse(rendered);
  } catch (_err) {
    return rendered;
  }
}
