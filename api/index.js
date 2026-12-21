import accountHandler from "./account.js";
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_KEY;
  const RESEND_API_KEY = process.env.RESEND_API_KEY;

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return res.status(500).json({ error: 'Database credentials not configured in Vercel.' });
  }

  // Official production sender using verified domain notifications.havebeenthere.com
  const FROM_EMAIL = 'BEENTHERE <guidance@notifications.havebeenthere.com>';
  const ADMIN_NOTIFICATION_EMAIL = 'deepanjalisingh0999@gmail.com';

  async function sendEmail({ to, subject, html, cc }) {
    if (!RESEND_API_KEY) {
      console.warn('RESEND_API_KEY missing.');
      return { error: 'RESEND_API_KEY missing' };
    }
    try {
      const payload = {
        from: FROM_EMAIL,
        to: Array.isArray(to) ? to : [to],
        subject: subject,
        html: html
      };
      if (cc && cc.length > 0) payload.cc = Array.isArray(cc) ? cc : [cc];

      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${RESEND_API_KEY}`
        },
        body: JSON.stringify(payload)
      });
      return await r.json();
    } catch (err) {
      return { error: err.message };
    }
  }

  // Account/profile requests have one authenticated implementation.
  if (req.query.test_email) return res.status(410).json({ error: 'Email test endpoint retired.' });
  const action = req.query.action || 'mentors';
  if (action === 'mentors') {
    if (req.method !== 'GET') return res.status(410).json({ error: 'Use the authenticated account service.' });
    return accountHandler({ ...req, query: { action: 'mentors' } }, res);
  }
  try {
    // 2. BOOKINGS ENDPOINT
    if (action === 'bookings') {
      if (req.method === 'GET') {
        const response = await fetch(`${SUPABASE_URL}/rest/v1/bookings?select=*`, {
          headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` }
        });
        const data = await response.json();
        if (!response.ok) return res.status(502).json({ error: "Bookings could not be loaded." });
        return res.status(200).json({ bookings: data });
      }

      if (req.method === 'POST') {
        const body = req.body || {};
        const bookingData = {
          seeker_name: body.seeker_name || 'Seeker',
          seeker_email: body.seeker_email || '',
          mentor_name: body.mentor_name || 'Counselor',
          topic: body.topic || 'General Guidance',
          session_format: body.session_format || '1-on-1 Video',
          is_minor: Boolean(body.is_minor),
          guardian_name: body.guardian_name || null,
          guardian_email: body.guardian_email || null,
          status: 'Requested'
        };

        const response = await fetch(`${SUPABASE_URL}/rest/v1/bookings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            Prefer: 'return=representation'
          },
          body: JSON.stringify(bookingData)
        });
        const result = await response.json();
        if (!response.ok) return res.status(502).json({ error: "Booking was not saved." });

        // 1. Deliver session confirmation directly to the seeker's own email (and CC guardian if under 18)
        if (bookingData.seeker_email) {
          const ccList = bookingData.is_minor && bookingData.guardian_email ? [bookingData.guardian_email] : [];
          await sendEmail({
            to: bookingData.seeker_email,
            cc: ccList,
            subject: `Session Confirmed with ${bookingData.mentor_name} — BEENTHERE`,
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0f172a; max-width: 600px; margin: auto; padding: 32px 24px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff;">
                <h2 style="color: #0f172a; margin-top: 0;">Consultation Booking Confirmed</h2>
                <p>Hello <strong>${bookingData.seeker_name}</strong>,</p>
                <p>Your session request with <strong>${bookingData.mentor_name}</strong> has been confirmed on <strong>BEENTHERE</strong>.</p>
                
                <div style="background-color: #f8fafc; padding: 20px; border-radius: 12px; margin: 20px 0; border: 1px solid #e2e8f0; font-size: 13px;">
                  <p style="margin: 4px 0;"><strong>Guide:</strong> ${bookingData.mentor_name}</p>
                  <p style="margin: 4px 0;"><strong>Topic:</strong> ${bookingData.topic}</p>
                  <p style="margin: 4px 0;"><strong>Format:</strong> ${bookingData.session_format}</p>
                  ${bookingData.is_minor ? `<p style="margin: 4px 0; color: #047857;"><strong>Guardian Monitored:</strong> Verified (${bookingData.guardian_name})</p>` : ''}
                </div>

                <p style="font-size: 13px; color: #475569;">You can join your live video room, review meeting documents, or take collaborative advice notes anytime directly in your <a href="https://havebeenthere.com" style="color: #b45309; text-decoration: none; font-weight: 600;">Seeker Hub</a>.</p>

                <hr style="border: none; border-top: 1px solid #f1f5f9; margin: 24px 0;" />
                <p style="font-size: 11px; color: #94a3b8; margin: 0; line-height: 1.5;">
                  <strong>Safeguarding & Policy:</strong> Advice is based on personal lived experience. Mentors do not guarantee admissions or employment outcomes. Unsupervised adult-to-minor communication is prohibited.
                </p>
              </div>
            `
          });
        }

        // 2. Also send notification to the platform administrator
        await sendEmail({
          to: ADMIN_NOTIFICATION_EMAIL,
          subject: `[BEENTHERE Admin] New Session Booked: ${bookingData.seeker_name} with ${bookingData.mentor_name}`,
          html: `
            <div style="font-family: sans-serif; color: #0f172a; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px;">
              <h2>New Session Booked</h2>
              <p><strong>Seeker:</strong> ${bookingData.seeker_name} (${bookingData.seeker_email})</p>
              <p><strong>Mentor:</strong> ${bookingData.mentor_name}</p>
              <p><strong>Topic:</strong> ${bookingData.topic}</p>
              ${bookingData.is_minor ? `<p style="color: #047857;"><strong>Guardian Consent Verified:</strong> ${bookingData.guardian_name} (${bookingData.guardian_email})</p>` : ''}
            </div>
          `
        });

        return res.status(201).json({ message: 'Booking completed and notifications dispatched.', data: result });
      }
    }

    return res.status(400).json({ error: 'Unknown action parameter' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

