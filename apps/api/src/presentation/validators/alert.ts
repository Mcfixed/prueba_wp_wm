import { z } from 'zod';

const channelEnum = z.enum(['WEBHOOK', 'EMAIL', 'SOCKET', 'INTERNAL_LOG']);

export const createAlertRuleSchema = z.object({
  sessionId: z.string().uuid(),
  // Una regla puede escuchar varios eventos.
  events: z.array(z.string().min(1)).min(1, 'Selecciona al menos un evento'),
  channels: z.array(channelEnum).min(1, 'Selecciona al menos un canal'),
  // Destinatarios de correo vinculados a la regla (opcional).
  recipientIds: z.array(z.string().uuid()).optional(),
});

export const updateAlertRuleSchema = z.object({
  events: z.array(z.string().min(1)).min(1).optional(),
  channels: z.array(channelEnum).min(1).optional(),
  recipientIds: z.array(z.string().uuid()).optional(),
  enabled: z.boolean().optional(),
});
