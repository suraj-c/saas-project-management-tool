import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { ENV, Env } from '../../config/env';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Idempotency key: identical keys are de-duplicated by the provider / our retry policy. */
  idempotencyKey: string;
}

/** Transactional email via Postmark HTTP API; logs instead of sending when no token is configured. */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(@Inject(ENV) private readonly env: Env) {}

  async send(msg: EmailMessage): Promise<void> {
    if (!this.env.POSTMARK_SERVER_TOKEN) {
      this.logger.log({ msg: 'email_skipped_no_provider', subject: msg.subject, idempotencyKey: msg.idempotencyKey });
      return;
    }
    const res = await fetch('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Postmark-Server-Token': this.env.POSTMARK_SERVER_TOKEN,
      },
      body: JSON.stringify({
        From: this.env.EMAIL_FROM,
        To: msg.to,
        Subject: msg.subject,
        TextBody: msg.text,
        HtmlBody: msg.html,
        MessageStream: 'outbound',
        Tag: msg.idempotencyKey,
      }),
    });
    if (!res.ok) {
      throw new Error(`Email provider responded ${res.status}`);
    }
  }
}

@Global()
@Module({ providers: [EmailService], exports: [EmailService] })
export class EmailModule {}
