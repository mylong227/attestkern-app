import { CACHE_CONTROL, HEADER, MIME } from '@attestkern/app-contracts';
import type { ServerResponse } from 'node:http';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';
import type { DiagnosticsReport } from '../services/observability/DiagnosticsReportBuilder.ts';
import type { HttpErrorWriter } from './HttpErrorWriter.ts';
import type { AppRequestContext } from '../runtime/RequestContext.ts';

/** GET /diagnostics adapter: emits the already-redacted in-process summary with no-store headers. */
export class DiagnosticsEndpoint {
  public constructor(
    private readonly report: () => DiagnosticsReport | undefined,
    private readonly errors: HttpErrorWriter,
  ) {}

  public serve(response: ServerResponse, context: AppRequestContext): void {
    const report = this.report();
    if (report === undefined) {
      this.errors.write(response, AppError.unavailable(AppText.t('诊断服务尚未就绪')), context);
      return;
    }
    response.writeHead(200, {
      [HEADER.contentType]: MIME.jsonPlain,
      [HEADER.cacheControl]: CACHE_CONTROL.noStore,
    });
    response.end(JSON.stringify(report));
  }
}
