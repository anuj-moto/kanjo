// Email out, through Postmark. Optional: without a server token and a confirmed sender, nothing is sent and the caller
// keeps to the app. A failure is reported, never thrown, so one bad address doesn't stop the rest.

export const emailOn = () => !!process.env.POSTMARK_SERVER_TOKEN && !!process.env.KANJO_SUMMARY_FROM;

export async function sendEmail(m: { to: string; subject: string; text: string; tag?: string }): Promise<boolean> {
  if (!emailOn()) return false;
  try {
    const res = await fetch('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Postmark-Server-Token': process.env.POSTMARK_SERVER_TOKEN!,
      },
      body: JSON.stringify({
        From: process.env.KANJO_SUMMARY_FROM,
        To: m.to,
        Subject: m.subject,
        TextBody: m.text,
        Tag: m.tag,
        MessageStream: 'outbound',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
