import nodemailer from 'nodemailer';
import fs from 'fs';
import { config } from '../../config';
import { logger } from '../logger';

interface EmailOptions {
  /** Destinatarios. Obligatorio: los avisos salen de las reglas de alerta. */
  to: string[];
  subject: string;
  html: string;
}

let transporter: nodemailer.Transporter | null = null;

/**
 * Dirección remitente ("correo que envía").
 * Se configura SOLO en el backend vía .env (SMTP_USER). No es editable desde la UI.
 */
export function getSenderEmail(): string {
  return config.smtp.user || '';
}

/** ¿Está el SMTP configurado en el backend (.env)? */
export function isEmailConfigured(): boolean {
  return Boolean(config.smtp.host && config.smtp.user && config.smtp.pass);
}

function getTransporter(): nodemailer.Transporter {
  if (transporter) return transporter;

  if (!isEmailConfigured()) {
    throw new Error(
      'SMTP no configurado en el backend (.env: SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS)'
    );
  }

  transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: {
      user: config.smtp.user,
      pass: config.smtp.pass,
    },
    ...buildTlsOptions(),
  });

  return transporter;
}

/**
 * Redes corporativas pueden interceptar TLS (p. ej. firewall Fortinet). El
 * certificado lo firma su CA, que Node no conoce por defecto. Si SMTP_CA_FILE
 * apunta a un bundle de CAs, se usa para validar la conexión SMTP.
 */
function buildTlsOptions(): { tls?: { ca: string } } {
  const caFile = config.smtp.caFile;
  if (!caFile) return {};

  try {
    const ca = fs.readFileSync(caFile, 'utf8');
    logger.info({ caFile }, 'SMTP: usando CA extra para validar TLS');
    return { tls: { ca } };
  } catch (error) {
    logger.warn({ caFile, error }, 'SMTP: no se pudo leer SMTP_CA_FILE; se usará la CA por defecto');
    return {};
  }
}

export async function sendEmail(options: EmailOptions): Promise<void> {
  const recipients = (options.to ?? []).map((r) => r.trim()).filter(Boolean);

  if (recipients.length === 0) {
    logger.warn('sendEmail called without recipients — nothing sent');
    return;
  }

  const transport = getTransporter();

  await transport.sendMail({
    from: `"WhatsApp Manager" <${getSenderEmail()}>`,
    to: recipients.join(', '),
    subject: options.subject,
    html: options.html,
  });

  logger.info({ to: recipients }, 'Email sent successfully');
}
