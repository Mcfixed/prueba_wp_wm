import { Request, Response, NextFunction } from 'express';
import { prisma } from '../../infrastructure/database/prisma';
import { NotFoundError } from '../../shared/errors/AppError';
import { getSenderEmail, isEmailConfigured, sendEmail } from '../../infrastructure/email';
import { logger } from '../../infrastructure/logger';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Remitente de los avisos (solo lectura).
 * Viene del backend (.env → SMTP_USER): el usuario no lo configura en la UI.
 */
export async function getSender(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.json({ sender: getSenderEmail(), configured: isEmailConfigured() });
  } catch (error) {
    next(error);
  }
}

/**
 * Destinatarios de avisos del usuario, con las notificaciones que tienen activas
 * (derivadas de las reglas de alerta que los incluyen y tienen canal EMAIL).
 */
export async function listRecipients(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const [recipients, fallbackRules] = await Promise.all([
      prisma.emailRecipient.findMany({
        where: { userId: req.user!.sub },
        orderBy: { createdAt: 'asc' },
        include: {
          rules: {
            where: { enabled: true, channels: { has: 'EMAIL' } },
            select: {
              id: true,
              events: true,
              session: { select: { id: true, name: true } },
            },
          },
        },
      }),
      // Reglas con canal Email que NO tienen destinatarios asignados: se envían
      // a todos los destinatarios activos (fallback), así que también cuentan
      // como "notificación activa".
      prisma.alertRule.findMany({
        where: {
          userId: req.user!.sub,
          enabled: true,
          channels: { has: 'EMAIL' },
          recipients: { none: {} },
        },
        select: {
          id: true,
          events: true,
          session: { select: { id: true, name: true } },
        },
      }),
    ]);

    res.json(
      recipients.map((r) => {
        const explicit = r.rules.map((rule) => ({
          ruleId: rule.id,
          sessionId: rule.session?.id ?? null,
          sessionName: rule.session?.name ?? 'Sesión eliminada',
          events: rule.events,
          fallback: false,
        }));

        const fallback = r.enabled
          ? fallbackRules.map((rule) => ({
              ruleId: rule.id,
              sessionId: rule.session?.id ?? null,
              sessionName: rule.session?.name ?? 'Sesión eliminada',
              events: rule.events,
              fallback: true,
            }))
          : [];

        return {
          id: r.id,
          email: r.email,
          enabled: r.enabled,
          createdAt: r.createdAt,
          notifications: [...explicit, ...fallback],
        };
      })
    );
  } catch (error) {
    next(error);
  }
}

export async function createRecipient(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Correo inválido' } });
      return;
    }

    const existing = await prisma.emailRecipient.findFirst({
      where: { userId: req.user!.sub, email },
    });
    if (existing) {
      res.status(409).json({ error: { code: 'ALREADY_EXISTS', message: 'Ese correo ya está en la lista' } });
      return;
    }

    const created = await prisma.emailRecipient.create({
      data: { userId: req.user!.sub, email },
    });

    logger.info({ recipientId: created.id }, 'Email recipient created');
    res.status(201).json({ id: created.id, email: created.email, enabled: created.enabled, notifications: [] });
  } catch (error) {
    next(error);
  }
}

export async function updateRecipient(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const recipient = await prisma.emailRecipient.findFirst({
      where: { id: req.params.id, userId: req.user!.sub },
    });
    if (!recipient) throw new NotFoundError('EmailRecipient', req.params.id);

    const { enabled } = req.body ?? {};
    const updated = await prisma.emailRecipient.update({
      where: { id: recipient.id },
      data: { enabled: typeof enabled === 'boolean' ? enabled : recipient.enabled },
    });

    res.json({ id: updated.id, email: updated.email, enabled: updated.enabled });
  } catch (error) {
    next(error);
  }
}

export async function deleteRecipient(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const recipient = await prisma.emailRecipient.findFirst({
      where: { id: req.params.id, userId: req.user!.sub },
    });
    if (!recipient) throw new NotFoundError('EmailRecipient', req.params.id);

    await prisma.emailRecipient.delete({ where: { id: recipient.id } });
    logger.info({ recipientId: recipient.id }, 'Email recipient deleted');
    res.json({ message: 'Recipient deleted' });
  } catch (error) {
    next(error);
  }
}

/**
 * Envía un correo de prueba para validar el SMTP del backend.
 * - Si se indica `to`, se envía solo a esa dirección.
 * - Si no, se envía a los destinatarios activos; si no hay ninguno, al remitente.
 * Devuelve el error SMTP real para poder diagnosticar (ej. credenciales).
 */
export async function sendTestEmail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!isEmailConfigured()) {
      res.status(400).json({
        error: {
          code: 'SMTP_NOT_CONFIGURED',
          message: 'SMTP no configurado en el backend (.env: SMTP_HOST / SMTP_USER / SMTP_PASS)',
        },
      });
      return;
    }

    const to = String(req.body?.to ?? '').trim();
    let targets: string[];

    if (to) {
      if (!EMAIL_RE.test(to)) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Correo inválido' } });
        return;
      }
      targets = [to];
    } else {
      const enabled = await prisma.emailRecipient.findMany({
        where: { userId: req.user!.sub, enabled: true },
        select: { email: true },
      });
      targets = enabled.map((r) => r.email);

      // Sin destinatarios: validamos el SMTP enviándolo al propio remitente.
      if (targets.length === 0) {
        targets = [getSenderEmail()].filter(Boolean);
      }
    }

    if (targets.length === 0) {
      res.status(400).json({
        error: { code: 'NO_RECIPIENTS', message: 'No hay destinatarios para la prueba' },
      });
      return;
    }

    try {
      await sendEmail({
        to: targets,
        subject: '[WhatsApp Manager] Correo de prueba',
        html: `
          <div style="font-family: Arial, sans-serif; padding: 20px;">
            <h2 style="margin: 0 0 10px 0;">Correo de prueba</h2>
            <p style="color: #374151; font-size: 14px;">
              Si estás leyendo esto, el SMTP del backend está funcionando correctamente.
            </p>
            <p style="color: #6b7280; font-size: 12px;">
              Enviado: ${new Date().toLocaleString()}<br/>
              Remitente: ${getSenderEmail()}
            </p>
          </div>
        `,
      });
    } catch (error: any) {
      logger.error({ error: error?.message, to: targets }, 'Test email failed');
      res.status(502).json({
        error: {
          code: 'EMAIL_SEND_FAILED',
          message: `No se pudo enviar: ${error?.message || 'error SMTP desconocido'}`,
        },
      });
      return;
    }

    logger.info({ to: targets, userId: req.user!.sub }, 'Test email sent');
    res.json({ success: true, to: targets, sender: getSenderEmail() });
  } catch (error) {
    next(error);
  }
}
