import { MailConnectionError, MailMessageError, MailProviderError, MailTimeoutError, MailTransport } from '@nestjs/mail';
import type { MailMessage, MailTransportResult, MailTransportSendOptions } from '@nestjs/mail';

export interface CloudflareTransportOptions {
  accountId: string;
  apiToken: string;
  /** For tests. */
  baseUrl?: string;
  timeoutMs?: number;
}

interface Answer {
  success?: boolean;
  errors?: Array<{ code?: unknown; message?: unknown }>;
  result?: { message_id?: string; delivered?: string[]; queued?: string[]; permanent_bounces?: string[]; suppressed_recipients?: string[] };
}

/**
 * The REST API of Cloudflare Email Sending. Unlike its SMTP server, which listens on port 465
 * only, it is reached by HTTPS: many hosting providers block outgoing SMTP.
 * https://developers.cloudflare.com/email-service/api/send-emails/rest-api/
 *
 * Cloudflare sets the Message-ID itself and knows no idempotency key. When its answer is lost, a mail
 * can therefore arrive twice: that is better than not at all.
 */
export class CloudflareTransport extends MailTransport {
  private readonly url: URL;
  private readonly timeoutMs: number;
  /** Not enumerable: it must not end up in a log. */
  readonly #apiToken: string;

  constructor(o: CloudflareTransportOptions) {
    super();
    this.url = new URL(`${o.baseUrl ?? 'https://api.cloudflare.com/client/v4'}/accounts/${encodeURIComponent(o.accountId)}/email/sending/send`);
    this.timeoutMs = o.timeoutMs ?? 30_000;
    this.#apiToken = o.apiToken;
  }

  async send(m: MailMessage, { signal }: MailTransportSendOptions): Promise<MailTransportResult> {
    // The service sends nothing of this; better an error than a mail without it.
    if (m.cc.length || m.bcc.length || m.replyTo.length || m.attachments.length || m.calendar) {
      throw new MailMessageError('content', 'has copies, a reply address or attachments, which CloudflareTransport does not send');
    }
    const { status, retryAfter, answer } = await this.post(
      JSON.stringify({
        from: m.from,
        to: m.to,
        subject: m.subject,
        ...(m.html ? { html: m.html } : {}),
        ...(m.text ? { text: m.text } : {}),
        headers: m.headers,
      }),
      signal,
    );
    const refused = (providerCode: string | undefined, more: { permanent?: boolean; retryAfterMs?: number } = {}) =>
      new MailProviderError({ provider: 'cloudflare', status, ...(providerCode ? { providerCode } : {}), ...more });
    if (status < 200 || status > 299) throw refused(errorCode(answer), retryAfter === undefined ? {} : { retryAfterMs: retryAfter });
    const r = answer?.success === true ? answer.result : undefined;
    // Permanent: asking again at once would not give a better answer.
    if (!r) throw refused(errorCode(answer) ?? 'unexpected answer', { permanent: true });
    const failed = new Set([...(r.permanent_bounces ?? []), ...(r.suppressed_recipients ?? [])].map((a) => a.toLowerCase()));
    const accepted = m.envelope.to.filter((a) => !failed.has(a.toLowerCase()));
    if (!accepted.length) throw refused(r.permanent_bounces?.length ? 'permanent bounce' : 'suppressed recipient', { permanent: true });
    return { accepted, ...(r.message_id ? { providerMessageId: r.message_id } : {}) };
  }

  private async post(body: string, signal: AbortSignal): Promise<{ status: number; retryAfter?: number; answer?: Answer }> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const either = AbortSignal.any([signal, timeout]);
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.#apiToken}`, 'content-type': 'application/json' },
        body,
        redirect: 'error',
        signal: either,
      });
      const text = await res.text();
      // Used after the body is read: Node 22 otherwise drops the signal before, and a stalled answer blocks for minutes.
      either.throwIfAborted();
      const seconds = Number(res.headers.get('retry-after') || NaN);
      return { status: res.status, ...(seconds >= 0 ? { retryAfter: seconds * 1000 } : {}), answer: parse(text) };
    } catch (err) {
      if (signal.aborted) throw signal.reason;
      if (timeout.aborted) throw new MailTimeoutError('request', this.timeoutMs, this.url.host);
      const cause = (err as { cause?: { code?: string } }).cause;
      throw new MailConnectionError(`Request to ${this.url.host} failed: ${cause?.code ?? 'network error'}`, { permanent: false, cause: err });
    }
  }
}

function parse(text: string): Answer | undefined {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' ? (v as Answer) : undefined;
  } catch {
    return undefined;
  }
}

/** For example `10101 email.sending.error.authentication.unauthorized`. Free text is left out: it can hold an address. */
function errorCode(a: Answer | undefined): string | undefined {
  const e = Array.isArray(a?.errors) ? a.errors[0] : undefined;
  const parts = [typeof e?.code === 'number' ? String(e.code) : '', typeof e?.message === 'string' && /^[\w.]+$/.test(e.message) ? e.message : ''];
  return parts.filter(Boolean).join(' ') || undefined;
}
