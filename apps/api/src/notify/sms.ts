/**
 * Template SMS delivery for notifications (spec F09). Same transport choice as
 * the OTP sender (citizen/otp-sender.ts): "console" logs (development only),
 * "webhook" POSTs a signed request to the operator's own DLT-registered SMS
 * gateway bridge. Only rendered approved templates are ever sent.
 */
import { createHmac, randomUUID } from 'node:crypto';
import type { Logger } from 'pino';

export interface SmsSender {
  /** Throws on failure; the caller retries with backoff. */
  sendTemplate(mobile: string, text: string, templateCode: string, dltTemplateId: string | null): Promise<void>;
}

const mask = (m: string) => (m.length <= 2 ? m : `${'x'.repeat(m.length - 2)}${m.slice(-2)}`);

export class ConsoleSms implements SmsSender {
  constructor(private readonly log: Logger) {}
  async sendTemplate(mobile: string, text: string, templateCode: string): Promise<void> {
    this.log.info({ to: mask(mobile), templateCode, text }, 'SMS (console, not sent)');
  }
}

export class WebhookSms implements SmsSender {
  constructor(private readonly url: string, private readonly secret: string) {}
  async sendTemplate(mobile: string, text: string, templateCode: string, dltTemplateId: string | null): Promise<void> {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const body = JSON.stringify({ mobile, text, templateCode, dltTemplateId, purpose: 'NOTIFY', requestId: randomUUID() });
    const signature = createHmac('sha256', this.secret).update(`${timestamp}.${body}`).digest('hex');
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-np-timestamp': timestamp, 'x-np-signature': signature },
      body,
      signal: AbortSignal.timeout(10_000),
      redirect: 'error'
    });
    if (!res.ok) throw new Error(`sms webhook returned ${res.status}`);
  }
}

/** In-memory sender for tests: records what would have been sent. */
export class CapturingSms implements SmsSender {
  readonly sent: { mobile: string; text: string; templateCode: string }[] = [];
  fail = false;
  async sendTemplate(mobile: string, text: string, templateCode: string): Promise<void> {
    if (this.fail) throw new Error('gateway down');
    this.sent.push({ mobile, text, templateCode });
  }
}
