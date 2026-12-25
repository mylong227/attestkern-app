import { SecretRedactor } from '../../../../host/kernel/util.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { DiagnosticsReport } from './DiagnosticsReportBuilder.ts';

/** Result of one explicit OTLP/HTTP JSON export attempt. */
export interface OtlpExportResult {
  readonly status: number;
  readonly bytes: number;
  readonly endpoint: string;
}

export interface OtlpDiagnosticsExporterOptions {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  readonly maxPayloadBytes?: number;
}

interface OtlpAttribute {
  readonly key: string;
  readonly value: { readonly stringValue?: string; readonly boolValue?: boolean; readonly intValue?: string };
}

/**
 * Optional OTLP/HTTP JSON logs exporter for already-redacted diagnostics reports.
 *
 * It is opt-in only (the CLI must receive `--otlp-endpoint`); importing this class,
 * building diagnostics, or serving `/diagnostics` never contacts the network.
 * No credentials in the URL and no redirects are accepted; failures and response
 * bodies never echo the report, collector output, or credentials.
 */
export class OtlpDiagnosticsExporter {
  private static readonly DEFAULT_TIMEOUT_MS = 5_000;
  private static readonly DEFAULT_MAX_BYTES = 512 * 1024;
  private static readonly LOG_PATH = '/v1/logs';

  public constructor(private readonly options: OtlpDiagnosticsExporterOptions = {}) {}

  /**
   * Validate an explicit collector URL and resolve its `/v1/logs` endpoint.
   * Credentials, fragments and query strings are rejected so tokens cannot leak
   * through endpoint diagnostics.
   */
  public static endpointOf(raw: string): URL {
    const text = raw.trim();
    if (text === '') throw AppError.validation('OTLP endpoint is required');
    let endpoint: URL;
    try {
      endpoint = new URL(text);
    } catch {
      throw AppError.validation('Invalid OTLP endpoint URL');
    }
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') {
      throw AppError.validation('OTLP endpoint must use HTTP or HTTPS');
    }
    if (endpoint.username !== '' || endpoint.password !== '' || endpoint.search !== '' || endpoint.hash !== '') {
      throw AppError.validation('OTLP endpoint must not include credentials, query or fragment');
    }
    if (!endpoint.pathname.endsWith(OtlpDiagnosticsExporter.LOG_PATH)) {
      endpoint.pathname = `${endpoint.pathname.replace(/\/+$/u, '')}${OtlpDiagnosticsExporter.LOG_PATH}`;
    }
    return endpoint;
  }

  /** Export one already-redacted report to a loopback/remote OTLP JSON collector. */
  public async export(report: DiagnosticsReport, rawEndpoint: string): Promise<OtlpExportResult> {
    const endpoint = OtlpDiagnosticsExporter.endpointOf(rawEndpoint);
    const now = this.options.now ?? Date.now;
    const reportJson = SecretRedactor.redactText(JSON.stringify(report));
    const generatedMs = Number.isFinite(Date.parse(report.generatedAt)) ? Date.parse(report.generatedAt) : now();
    const attributes: OtlpAttribute[] = [
      { key: 'attestkern.schema.version', value: { intValue: String(report.schemaVersion) } },
      { key: 'attestkern.storage.ok', value: { boolValue: report.storage.verify.ok === true } },
      { key: 'attestkern.error.count', value: { intValue: String(report.observability.errorCount) } },
      { key: 'attestkern.lifecycle.state', value: { stringValue: report.lifecycle.state } },
      { key: 'attestkern.report.redacted', value: { boolValue: true } },
    ];
    const payload = {
      resourceLogs: [{
        resource: {
          attributes: [
            { key: 'service.name', value: { stringValue: 'attestkern' } },
            { key: 'service.version', value: { stringValue: report.version.app } },
            { key: 'host.arch', value: { stringValue: report.version.arch } },
            { key: 'telemetry.sdk.name', value: { stringValue: 'attestkern-diagnostics' } },
          ],
        },
        scopeLogs: [{
          scope: { name: 'attestkern.diagnostics', version: report.version.app },
          logRecords: [{
            timeUnixNano: String(Math.max(0, Math.trunc(generatedMs)) * 1_000_000),
            observedTimeUnixNano: String(Math.max(0, Math.trunc(now())) * 1_000_000),
            severityNumber: 9,
            severityText: 'INFO',
            body: { stringValue: reportJson },
            attributes,
          }],
        }],
      }],
    };
    const body = JSON.stringify(payload);
    const bytes = Buffer.byteLength(body);
    const maxBytes = this.options.maxPayloadBytes ?? OtlpDiagnosticsExporter.DEFAULT_MAX_BYTES;
    if (bytes > maxBytes) {
      throw AppError.validation('OTLP diagnostics payload exceeds the safety limit');
    }
    const request = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await request(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(this.options.timeoutMs ?? OtlpDiagnosticsExporter.DEFAULT_TIMEOUT_MS),
      });
    } catch {
      throw AppError.unavailable('OTLP diagnostics export failed');
    }
    try { await response.body?.cancel(); } catch { /* response disposal must not replace status */ }
    if (!response.ok) {
      throw AppError.unavailable(`OTLP collector rejected diagnostics (${String(response.status)})`);
    }
    return { status: response.status, bytes, endpoint: `${endpoint.origin}${endpoint.pathname}` };
  }
}
