import nodemailer, { type SendMailOptions, type Transporter } from "nodemailer";
import { env } from "../../core/env";
import { logger } from "../../core/logger";
import { appConfigService, loadAppLogo, loadCompanyLogo } from "../appConfig";

const sans =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const mono = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";

/** Blue email palette, close to the navy of the app logo. */
const color = {
  accent: "#1e40af",
  accentDark: "#172f80",
  accentTint: "#eaf0ff",
  ink: "#0f172a",
  body: "#334155",
  muted: "#64748b",
  faint: "#8a96a8",
  line: "#e2e8f0",
  surface: "#f6f8fc",
  page: "#eef2f8",
};

const DEFAULT_BRAND = "Sumber Kreasi Cemerlang";
const POWERED_BY_URL = "https://oursolution.id";
/** Content id the logo is attached under; the layout shows it as cid:${LOGO_CID}. */
const LOGO_CID = "company-logo@erp";
/** Image types mail clients show inline (SVG and WebP are not reliable). */
const INLINE_LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/gif"]);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

type Branding = {
  name: string;
  address: string;
  phone: string;
  email: string;
  website: string;
};

/** Live company details from Admin › Config. */
function branding(): Branding {
  const config = appConfigService.getAppConfig();
  return {
    name: config.companyName.trim() || DEFAULT_BRAND,
    address: config.address.trim(),
    phone: config.phone.trim(),
    email: config.email.trim(),
    website: config.website.trim(),
  };
}

function absoluteAppLink(link: string): string {
  if (/^https?:\/\//i.test(link)) return link;
  return `${trimSlash(env.frontendUrl)}${link.startsWith("/") ? link : `/${link}`}`;
}

function websiteHref(website: string): string {
  return /^https?:\/\//i.test(website) ? website : `https://${website}`;
}

function header(b: Branding, hasLogo: boolean): string {
  const name = escapeHtml(b.name);
  const mark = hasLogo
    ? `<img src="cid:${LOGO_CID}" alt="${name}" height="40" style="display:block;height:40px;width:auto;max-width:160px;border:0;outline:none;text-decoration:none;" />`
    : `<table role="presentation" cellspacing="0" cellpadding="0"><tr><td align="center" valign="middle" width="40" height="40" bgcolor="${color.accent}" style="width:40px;height:40px;border-radius:10px;background-color:${color.accent};font-family:${sans};font-size:15px;font-weight:700;letter-spacing:0.04em;color:#ffffff;">${escapeHtml(initials(b.name))}</td></tr></table>`;
  return `
    <table role="presentation" cellspacing="0" cellpadding="0">
      <tr>
        <td valign="middle" style="padding-right:14px;">${mark}</td>
        <td valign="middle" style="font-family:${sans};font-size:17px;font-weight:700;line-height:1.25;letter-spacing:-0.01em;color:${color.ink};">${name}</td>
      </tr>
    </table>`;
}

/** "Sumber Kreasi Cemerlang" → "SK"; skips "PT"/"CV". */
function initials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(pt|cv|tbk)$/i.test(w));
  return (words.slice(0, 2).map((w) => w.charAt(0)).join("") || "S").toUpperCase();
}

/** Company details at the bottom of the card. */
function companyBlock(b: Branding): string {
  const contact = [
    b.phone && escapeHtml(b.phone),
    b.email &&
      `<a href="mailto:${escapeHtml(b.email)}" style="color:${color.muted};text-decoration:none;">${escapeHtml(b.email)}</a>`,
    b.website &&
      `<a href="${escapeHtml(websiteHref(b.website))}" target="_blank" style="color:${color.muted};text-decoration:none;">${escapeHtml(b.website.replace(/^https?:\/\//i, ""))}</a>`,
  ]
    .filter(Boolean)
    .join(" &nbsp;&middot;&nbsp; ");
  return `
    <p style="margin:0 0 4px;font-family:${sans};font-size:14px;font-weight:600;color:${color.ink};">${escapeHtml(b.name)}</p>
    ${b.address ? `<p style="margin:0 0 4px;font-family:${sans};font-size:13px;line-height:1.55;color:${color.muted};">${escapeHtml(b.address).replace(/\r?\n/g, "<br />")}</p>` : ""}
    ${contact ? `<p style="margin:0;font-family:${sans};font-size:13px;line-height:1.55;color:${color.muted};">${contact}</p>` : ""}`;
}

function button(href: string, label: string): string {
  const url = escapeHtml(href);
  return `
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:28px 0 0;">
      <tr>
        <td align="center" bgcolor="${color.accent}" style="border-radius:10px;background-color:${color.accent};">
          <a href="${url}" target="_blank" style="display:inline-block;padding:14px 30px;font-family:${sans};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(label)} &rarr;</a>
        </td>
      </tr>
    </table>
    <p style="margin:24px 0 0;font-family:${sans};font-size:13px;line-height:1.55;color:${color.muted};word-break:break-all;">
      Button not working? Paste this link into your browser:<br />
      <a href="${url}" target="_blank" style="color:${color.accent};text-decoration:underline;">${url}</a>
    </p>`;
}

function paragraph(html: string): string {
  return `<p style="margin:0 0 16px;font-family:${sans};font-size:16px;line-height:1.65;color:${color.body};">${html}</p>`;
}

/** A quieter closing line, set off by a rule. */
function note(html: string): string {
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:32px 0 0;">
      <tr>
        <td style="border-top:1px solid ${color.line};padding-top:20px;font-family:${sans};font-size:14px;line-height:1.6;color:${color.muted};">${html}</td>
      </tr>
    </table>`;
}

/**
 * Branded email shell. `heading`, `preheader` and `eyebrow` are plain text
 * (escaped here); `innerHtml` is trusted markup built by the caller.
 */
function layout(
  heading: string,
  innerHtml: string,
  options: { preheader?: string; eyebrow?: string; hasLogo: boolean },
): string {
  const b = branding();
  const title = escapeHtml(`${heading} · ${b.name}`);
  const preheader = escapeHtml(options.preheader ?? heading);
  const eyebrow = options.eyebrow
    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 14px;"><tr><td bgcolor="${color.accentTint}" style="background-color:${color.accentTint};border-radius:999px;padding:5px 12px;font-family:${sans};font-size:12px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:${color.accent};">${escapeHtml(options.eyebrow)}</td></tr></table>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="x-apple-disable-message-reformatting" />
<meta name="color-scheme" content="light only" />
<meta name="supported-color-schemes" content="light" />
<title>${title}</title>
</head>
<body style="margin:0;padding:0;background-color:${color.page};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${color.page}" style="background-color:${color.page};">
  <tr>
    <td align="center" style="padding:40px 16px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;">
        <tr>
          <td bgcolor="#ffffff" style="background-color:#ffffff;border:1px solid ${color.line};border-radius:16px;overflow:hidden;">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
              <tr>
                <td height="5" bgcolor="${color.accent}" style="height:5px;line-height:5px;font-size:0;background-color:${color.accent};">&nbsp;</td>
              </tr>
              <tr>
                <td style="padding:28px 40px 24px;border-bottom:1px solid ${color.line};">${header(b, options.hasLogo)}</td>
              </tr>
              <tr>
                <td style="padding:36px 40px 40px;">
                  ${eyebrow}
                  <h1 style="margin:0 0 20px;font-family:${sans};font-size:26px;font-weight:700;line-height:1.25;letter-spacing:-0.02em;color:${color.ink};">${escapeHtml(heading)}</h1>
                  ${innerHtml}
                </td>
              </tr>
              <tr>
                <td bgcolor="${color.surface}" style="background-color:${color.surface};border-top:1px solid ${color.line};padding:24px 40px;">${companyBlock(b)}</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td align="center" style="padding:24px 16px 0;text-align:center;">
            <p style="margin:0 0 6px;font-family:${sans};font-size:13px;line-height:1.55;color:${color.faint};">
              This is an automated message. Please don&rsquo;t reply to this email.<br />
              &copy; ${new Date().getFullYear()} ${escapeHtml(b.name)}
            </p>
            <p style="margin:14px 0 0;font-family:${sans};font-size:13px;line-height:1.5;color:${color.faint};">
              Powered by <a href="${POWERED_BY_URL}" target="_blank" style="color:${color.muted};font-weight:600;text-decoration:none;">oursolution.id</a>
            </p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>
`;
}

class MailService {
  private readonly transporter: Transporter = nodemailer.createTransport({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure,
    auth: { user: env.smtpUser, pass: env.smtpPassword },
  });
  private readonly source = "modules/mail/mail.service.ts";

  constructor() {
    void this.transporter
      .verify()
      .then(() => {
        logger.debug("SMTP connection is ready", this.source, "verify");
      })
      .catch((error: unknown) => {
        logger.error(
          `SMTP connection failed: ${error instanceof Error ? error.message : String(error)}`,
          this.source,
          "verify",
        );
      });
  }

  /**
   * The app logo from Admin › Config, else the company logo, when it is a
   * type mail clients can show.
   */
  private async logo(): Promise<{ buffer: Buffer; contentType: string } | null> {
    for (const load of [loadAppLogo, loadCompanyLogo]) {
      const logo = await load();
      if (logo && INLINE_LOGO_TYPES.has(logo.contentType.toLowerCase())) return logo;
    }
    return null;
  }

  /**
   * Sends from MAIL_FROM under the company name, with the logo attached
   * inline so it shows without remote images.
   */
  private async send(options: {
    to: string;
    subject: string;
    heading: string;
    innerHtml: string;
    preheader?: string;
    eyebrow?: string;
    replyTo?: SendMailOptions["replyTo"];
  }): Promise<void> {
    const inlineLogo = await this.logo();
    await this.transporter.sendMail({
      from: { name: branding().name, address: env.mailFrom },
      to: options.to,
      replyTo: options.replyTo,
      subject: options.subject,
      html: layout(options.heading, options.innerHtml, {
        preheader: options.preheader,
        eyebrow: options.eyebrow,
        hasLogo: inlineLogo !== null,
      }),
      attachments: inlineLogo
        ? [
            {
              filename: "logo",
              content: inlineLogo.buffer,
              contentType: inlineLogo.contentType,
              cid: LOGO_CID,
              contentDisposition: "inline",
            },
          ]
        : [],
    });
  }

  async sendOtp(to: string, otp: string): Promise<boolean> {
    const name = branding().name;
    try {
      await this.send({
        to,
        subject: `${otp} is your ${name} verification code`,
        heading: "Verify your email",
        eyebrow: "Account security",
        preheader: `Your verification code is ${otp}`,
        innerHtml: `
          ${paragraph("Enter this one-time code to continue. It expires shortly, so use it soon.")}
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:12px 0 0;">
            <tr>
              <td align="center" bgcolor="${color.surface}" style="background-color:${color.surface};border:1px solid ${color.line};border-radius:12px;padding:26px 16px;">
                <p style="margin:0 0 10px;font-family:${sans};font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:${color.muted};">Your code</p>
                <p style="margin:0;font-family:${mono};font-size:38px;font-weight:700;letter-spacing:0.32em;color:${color.ink};">${escapeHtml(otp)}</p>
              </td>
            </tr>
          </table>
          ${note(`Never share this code with anyone, including ${escapeHtml(name)} staff. If you didn&rsquo;t ask for it, you can ignore this email.`)}
        `,
      });

      logger.debug(`OTP email sent to ${to}`, this.source, "sendOtp");
      return true;
    } catch (error) {
      logger.error(
        error instanceof Error ? error.message : String(error),
        this.source,
        "sendOtp",
      );
      return false;
    }
  }

  async sendNotification(
    to: string,
    input: {
      title: string;
      body: string;
      link?: string | null;
      html?: string | null;
    },
  ): Promise<boolean> {
    const title = input.title.trim();
    const body = input.body.trim();
    const customHtml = input.html?.trim() || null;
    const link = input.link?.trim() || null;
    const absoluteLink = link ? absoluteAppLink(link) : null;

    const bodyBlock = customHtml
      ? `<div style="margin:0;font-family:${sans};font-size:16px;line-height:1.65;color:${color.body};">${customHtml}</div>`
      : paragraph(escapeHtml(body).replace(/\r?\n/g, "<br />"));

    try {
      await this.send({
        to,
        subject: title,
        heading: title,
        eyebrow: "Notification",
        preheader: body.slice(0, 140) || title,
        innerHtml: `${bodyBlock}${absoluteLink ? button(absoluteLink, "Open in app") : ""}`,
      });

      logger.debug(
        `Notification email sent to ${to}`,
        this.source,
        "sendNotification",
      );
      return true;
    } catch (error) {
      logger.error(
        error instanceof Error ? error.message : String(error),
        this.source,
        "sendNotification",
      );
      return false;
    }
  }

  /** Website "Request a quote" form, sent to the company inbox; replies go to the visitor. */
  async sendQuoteRequest(
    to: string,
    input: {
      name: string;
      email: string;
      company: string;
      phone: string;
      service: string;
      location: string;
      message: string;
    },
  ): Promise<boolean> {
    const rows: [string, string][] = [
      ["Name", input.name],
      ["Email", input.email],
      ["Company", input.company],
      ["Phone", input.phone],
      ["Service", input.service],
      ["Location", input.location],
    ];
    const table = rows
      .filter(([, value]) => value)
      .map(
        ([label, value], i) => `
          <tr>
            <td width="120" style="width:120px;padding:12px 16px 12px 0;${i > 0 ? `border-top:1px solid ${color.line};` : ""}font-family:${sans};font-size:14px;color:${color.muted};vertical-align:top;">${label}</td>
            <td style="padding:12px 0;${i > 0 ? `border-top:1px solid ${color.line};` : ""}font-family:${sans};font-size:15px;font-weight:600;color:${color.ink};word-break:break-word;">${escapeHtml(value)}</td>
          </tr>`,
      )
      .join("");
    const message = input.message
      ? `
          <p style="margin:28px 0 10px;font-family:${sans};font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:${color.muted};">Message</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            <tr>
              <td style="border-left:3px solid ${color.accent};background-color:${color.surface};border-radius:0 10px 10px 0;padding:16px 20px;font-family:${sans};font-size:15px;line-height:1.65;color:${color.body};">${escapeHtml(input.message).replace(/\r?\n/g, "<br />")}</td>
            </tr>
          </table>`
      : "";
    const subject = `Quote request from ${input.name}${input.company ? ` (${input.company})` : ""}`;
    try {
      await this.send({
        to,
        subject,
        replyTo: { address: input.email, name: input.name },
        heading: "New quote request",
        eyebrow: "Website",
        preheader: subject,
        innerHtml: `
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${table}</table>
          ${message}
          ${note("Sent from the Request a quote form on the website. Reply to this email to answer the visitor directly.")}
        `,
      });
      logger.debug(`Quote request emailed to ${to}`, this.source, "sendQuoteRequest");
      return true;
    } catch (error) {
      logger.error(
        error instanceof Error ? error.message : String(error),
        this.source,
        "sendQuoteRequest",
      );
      return false;
    }
  }

  async sendResetPasswordLink(to: string, resetUrl: string): Promise<boolean> {
    const name = branding().name;
    try {
      await this.send({
        to,
        subject: `Reset your ${name} password`,
        heading: "Reset your password",
        eyebrow: "Account security",
        preheader: `Reset the password for your ${name} account`,
        innerHtml: `
          ${paragraph(`We received a request to reset the password for your ${escapeHtml(name)} account. Choose a new one with the button below. The link expires shortly.`)}
          ${button(resetUrl, "Reset password")}
          ${note("Didn&rsquo;t ask for this? You can ignore this email. Your password stays the same.")}
        `,
      });

      logger.debug(
        `Reset password email sent to ${to} - ${resetUrl}`,
        this.source,
        "sendResetPasswordLink",
      );
      return true;
    } catch (error) {
      logger.error(
        error instanceof Error ? error.message : String(error),
        this.source,
        "sendResetPasswordLink",
      );
      return false;
    }
  }
}

export const mailer = new MailService();
