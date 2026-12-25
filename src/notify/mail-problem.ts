import { MailConnectionError, MailProviderError, MailSmtpError, MailTimeoutError } from '@nestjs/mail';

/** What the log says about a mail that was not sent. Without the text of the other side: it can hold the address. */
export function mailProblem(err: unknown): string {
  // Their messages name the server, the step and the code of the operating system. One quotes what the server said.
  if (err instanceof MailConnectionError || err instanceof MailTimeoutError) return err.message.replace(/:?\s*".*/s, '');
  if (err instanceof MailProviderError) return `${err.provider} answered ${err.code}${err.providerCode ? ` ${err.providerCode}` : ''}`;
  if (err instanceof MailSmtpError) return `the mail server answered ${err.code}${err.enhancedCode ? ` ${err.enhancedCode}` : ''} to ${err.command}`;
  const e = err as { name?: string; code?: unknown } | undefined;
  return `${e?.name ?? 'Error'} ${e?.code ?? ''}`.trim();
}
