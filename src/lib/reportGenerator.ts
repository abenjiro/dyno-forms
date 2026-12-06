/**
 * Automated Submission Report Generator
 * Produces CSV, Excel SpreadsheetML (.xls), and structured JSON summary digests
 * for both direct dashboard downloads and automated batch integration attachments.
 */

import { FormNode, ContainerNode, FormSchema } from '@/types/schema';

export type ReportFormat = 'csv' | 'xls' | 'json';
export type BatchReportOption = 'none' | 'csv' | 'xls' | 'json' | 'all';

export interface ExtractedField {
  id: string;
  name: string;
  label: string;
}

export interface ReportFormMetadata {
  id: string;
  title: string;
  slug?: string | null;
  status?: string;
  currentVersion?: number;
  schema?: any;
}

export interface ReportSubmissionRecord {
  id: string;
  submittedAt: Date | string;
  paymentStatus: string;
  voucherCode?: string | null;
  ipHash?: string | null;
  data?: any;
  submitter?: {
    email?: string | null;
    fullName?: string | null;
  } | null;
}

export interface GeneratedReport {
  format: ReportFormat;
  filename: string;
  mimeType: string;
  content: string;
  base64: string;
  sizeBytes: number;
  digest?: Record<string, any>;
}

export function normalizeReportFormat(raw?: string | null): BatchReportOption {
  if (!raw) return 'none';
  const v = raw.trim().toLowerCase();
  if (v === 'csv') return 'csv';
  if (v === 'xls' || v === 'excel' || v === 'xlsx') return 'xls';
  if (v === 'json') return 'json';
  if (v === 'all') return 'all';
  return 'none';
}

export function extractFieldsFromAst(schema: FormSchema | any): ExtractedField[] {
  const fields: ExtractedField[] = [];
  const seen = new Set<string>();

  function walk(node: FormNode) {
    if (!node) return;

    if (node.isContainer && Array.isArray((node as ContainerNode).children)) {
      for (const child of (node as ContainerNode).children) {
        walk(child);
      }
    } else {
      const fieldKey = node.name || node.id;
      if (fieldKey && !seen.has(fieldKey)) {
        seen.add(fieldKey);
        fields.push({
          id: node.id || fieldKey,
          name: fieldKey,
          label: (node as any).label || (node as any).fieldProps?.label || fieldKey,
        });
      }
    }
  }

  if (schema?.root) {
    walk(schema.root);
  }

  return fields;
}

function escapeCsvCell(value: any): string {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'object') {
    value = JSON.stringify(value);
  }
  const stringVal = String(value);
  const escaped = stringVal.replace(/"/g, '""');
  return `"${escaped}"`;
}

function escapeXml(value: any): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    value = JSON.stringify(value);
  }
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toIsoString(val: Date | string): string {
  if (val instanceof Date) return val.toISOString();
  const parsed = new Date(val);
  return isNaN(parsed.getTime()) ? String(val) : parsed.toISOString();
}

function collectColumns(
  schema: any,
  submissions: ReportSubmissionRecord[]
): ExtractedField[] {
  const astFields = extractFieldsFromAst(schema);
  const extraKeys = new Set<string>();

  for (const sub of submissions) {
    if (sub.data && typeof sub.data === 'object') {
      for (const k of Object.keys(sub.data as Record<string, any>)) {
        if (!astFields.some((f) => f.name === k || f.id === k)) {
          extraKeys.add(k);
        }
      }
    }
  }

  for (const key of extraKeys) {
    astFields.push({ id: key, name: key, label: key });
  }

  return astFields;
}

export function generateSubmissionReport(params: {
  form: ReportFormMetadata;
  submissions: ReportSubmissionRecord[];
  format: ReportFormat;
  filenamePrefix?: string;
}): GeneratedReport {
  const { form, submissions, format, filenamePrefix } = params;
  const astFields = collectColumns(form.schema, submissions);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const baseFilename = filenamePrefix || `${form.slug || 'form'}-submissions-${dateStamp}`;

  const headers = [
    'Submission ID',
    'Submitted At (UTC)',
    'Payment Status',
    'Voucher Code',
    'Submitter Email',
    'Submitter Name',
    ...astFields.map((f) => f.label),
    'IP Hash',
  ];

  if (format === 'json') {
    const digest = {
      reportGeneratedAt: new Date().toISOString(),
      form: {
        id: form.id,
        title: form.title,
        slug: form.slug || null,
        status: form.status || 'published',
        currentVersion: form.currentVersion || 1,
      },
      summary: {
        totalRecords: submissions.length,
        paidCount: submissions.filter((s) => s.paymentStatus === 'paid').length,
        voucherWaivedCount: submissions.filter((s) => s.paymentStatus === 'voucher_waived').length,
        freeCount: submissions.filter((s) => s.paymentStatus === 'free').length,
      },
      columns: astFields.map((f) => ({ id: f.id, name: f.name, label: f.label })),
      records: submissions.map((sub) => ({
        submissionId: sub.id,
        submittedAt: toIsoString(sub.submittedAt),
        paymentStatus: sub.paymentStatus,
        voucherCode: sub.voucherCode || null,
        submitter: sub.submitter
          ? { email: sub.submitter.email || null, fullName: sub.submitter.fullName || null }
          : null,
        answers: sub.data || {},
      })),
    };

    const content = JSON.stringify(digest, null, 2);
    const buf = Buffer.from(content, 'utf8');
    return {
      format: 'json',
      filename: `${baseFilename}.json`,
      mimeType: 'application/json; charset=utf-8',
      content,
      base64: buf.toString('base64'),
      sizeBytes: buf.byteLength,
      digest,
    };
  }

  if (format === 'xls') {
    const xmlHeaderCells = headers
      .map((h) => `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
      .join('');

    const xmlDataRows = submissions
      .map((sub) => {
        const data = (sub.data || {}) as Record<string, any>;
        const fieldVals = astFields.map((field) =>
          data[field.name] !== undefined ? data[field.name] : data[field.id]
        );
        const rowValues = [
          sub.id,
          toIsoString(sub.submittedAt),
          sub.paymentStatus,
          sub.voucherCode || '',
          sub.submitter?.email || '',
          sub.submitter?.fullName || '',
          ...fieldVals,
          sub.ipHash || '',
        ];
        const cells = rowValues
          .map((v) => `<Cell><Data ss:Type="String">${escapeXml(v)}</Data></Cell>`)
          .join('');
        return `<Row>${cells}</Row>`;
      })
      .join('\n');

    const paidCount = submissions.filter((s) => s.paymentStatus === 'paid').length;
    const voucherCount = submissions.filter((s) => s.paymentStatus === 'voucher_waived').length;
    const freeCount = submissions.filter((s) => s.paymentStatus === 'free').length;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Header">
      <Font ss:Bold="1"/>
      <Interior ss:Color="#EEF2FF" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="Summary">
    <Table>
      <Row><Cell ss:StyleID="Header"><Data ss:Type="String">Metric</Data></Cell><Cell ss:StyleID="Header"><Data ss:Type="String">Value</Data></Cell></Row>
      <Row><Cell><Data ss:Type="String">Form Title</Data></Cell><Cell><Data ss:Type="String">${escapeXml(form.title)}</Data></Cell></Row>
      <Row><Cell><Data ss:Type="String">Form ID</Data></Cell><Cell><Data ss:Type="String">${escapeXml(form.id)}</Data></Cell></Row>
      <Row><Cell><Data ss:Type="String">Generated At (UTC)</Data></Cell><Cell><Data ss:Type="String">${escapeXml(new Date().toISOString())}</Data></Cell></Row>
      <Row><Cell><Data ss:Type="String">Total Submissions</Data></Cell><Cell><Data ss:Type="Number">${submissions.length}</Data></Cell></Row>
      <Row><Cell><Data ss:Type="String">Paid</Data></Cell><Cell><Data ss:Type="Number">${paidCount}</Data></Cell></Row>
      <Row><Cell><Data ss:Type="String">Voucher Waived</Data></Cell><Cell><Data ss:Type="Number">${voucherCount}</Data></Cell></Row>
      <Row><Cell><Data ss:Type="String">Free</Data></Cell><Cell><Data ss:Type="Number">${freeCount}</Data></Cell></Row>
    </Table>
  </Worksheet>
  <Worksheet ss:Name="Submissions">
    <Table>
      <Row>${xmlHeaderCells}</Row>
      ${xmlDataRows}
    </Table>
  </Worksheet>
</Workbook>`;

    const buf = Buffer.from(workbookXml, 'utf8');
    return {
      format: 'xls',
      filename: `${baseFilename}.xls`,
      mimeType: 'application/vnd.ms-excel; charset=utf-8',
      content: workbookXml,
      base64: buf.toString('base64'),
      sizeBytes: buf.byteLength,
    };
  }

  // Default: CSV
  const csvRows: string[] = [headers.map(escapeCsvCell).join(',')];
  for (const sub of submissions) {
    const data = (sub.data || {}) as Record<string, any>;
    const fieldValues = astFields.map((field) => {
      const val = data[field.name] !== undefined ? data[field.name] : data[field.id];
      return escapeCsvCell(val);
    });

    const row = [
      escapeCsvCell(sub.id),
      escapeCsvCell(toIsoString(sub.submittedAt)),
      escapeCsvCell(sub.paymentStatus),
      escapeCsvCell(sub.voucherCode || ''),
      escapeCsvCell(sub.submitter?.email || ''),
      escapeCsvCell(sub.submitter?.fullName || ''),
      ...fieldValues,
      escapeCsvCell(sub.ipHash || ''),
    ];

    csvRows.push(row.join(','));
  }

  const csvOutput = csvRows.join('\r\n');
  const buf = Buffer.from(csvOutput, 'utf8');
  return {
    format: 'csv',
    filename: `${baseFilename}.csv`,
    mimeType: 'text/csv; charset=utf-8',
    content: csvOutput,
    base64: buf.toString('base64'),
    sizeBytes: buf.byteLength,
  };
}

export function generateBatchReportAttachments(params: {
  form: ReportFormMetadata;
  submissions: ReportSubmissionRecord[];
  reportFormat: BatchReportOption;
  batchId?: string;
}): GeneratedReport[] {
  const { form, submissions, reportFormat, batchId } = params;
  if (!reportFormat || reportFormat === 'none') {
    return [];
  }

  const formats: ReportFormat[] =
    reportFormat === 'all' ? ['csv', 'xls', 'json'] : [reportFormat];

  const dateStamp = new Date().toISOString().slice(0, 10);
  const suffix = batchId ? `-${batchId}` : '';
  const prefix = `${form.slug || 'form'}-batch${suffix}-${dateStamp}`;

  return formats.map((format) =>
    generateSubmissionReport({
      form,
      submissions,
      format,
      filenamePrefix: prefix,
    })
  );
}
