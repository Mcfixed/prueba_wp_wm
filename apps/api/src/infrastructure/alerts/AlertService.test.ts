import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Unit tests for the alert matching/delivery logic:
 *  - a rule with several events matches when ANY of them fires
 *  - EMAIL goes to the rule's linked (enabled) recipients
 *  - EMAIL falls back to all enabled recipients when the rule has none
 */

const h = vi.hoisted(() => ({
  rule: null as any,
  linkedRecipients: [] as { id: string; email: string; enabled: boolean }[],
  fallbackRecipients: [] as { email: string }[],
}));

vi.mock('../database/prisma', () => ({
  prisma: {
    alertRule: { findMany: vi.fn(async () => (h.rule ? [h.rule] : [])) },
    alertHistory: { create: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({})) },
    log: { create: vi.fn(async () => ({})) },
    emailRecipient: { findMany: vi.fn(async () => h.fallbackRecipients) },
  },
}));

vi.mock('../websocket', () => ({
  emitToSession: vi.fn(),
  emitToUser: vi.fn(),
}));

vi.mock('./WebhookDelivery', () => ({ sendWebhook: vi.fn(async () => ({})) }));

vi.mock('../email', () => ({
  sendEmail: vi.fn(async () => undefined),
  getSenderEmail: () => 'notificador@ast.cl',
  isEmailConfigured: () => true,
}));

import { prisma } from '../database/prisma';
import { sendEmail } from '../email';
import { AlertService } from './AlertService';

const prismaMock = prisma as any;
const sendEmailMock = sendEmail as unknown as ReturnType<typeof vi.fn>;

const SESSION_ID = 'sess-1';

function buildRule(overrides: Partial<any> = {}) {
  return {
    id: 'rule-1',
    sessionId: SESSION_ID,
    userId: 'user-1',
    events: ['SESSION_CONNECTED', 'RETRIES_EXHAUSTED'],
    channels: ['EMAIL'],
    enabled: true,
    session: { name: 'ASTBOT', userId: 'user-1' },
    recipients: h.linkedRecipients,
    ...overrides,
  };
}

describe('AlertService', () => {
  beforeEach(() => {
    h.rule = null;
    h.linkedRecipients = [];
    h.fallbackRecipients = [];
    sendEmailMock.mockClear();
    prismaMock.alertRule.findMany.mockClear();
    prismaMock.log.create.mockClear();
  });

  it('busca la regla por cualquiera de sus eventos (events has)', async () => {
    h.linkedRecipients = [{ id: 'r1', email: 'avisos@ast.cl', enabled: true }];
    h.rule = buildRule();

    await new AlertService().evaluateAndNotify(SESSION_ID, 'RETRIES_EXHAUSTED', { retries: 5 });

    expect(prismaMock.alertRule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sessionId: SESSION_ID,
          enabled: true,
          events: { has: 'RETRIES_EXHAUSTED' },
        }),
      })
    );
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it('envía el email a los destinatarios vinculados y activos de la regla', async () => {
    h.linkedRecipients = [
      { id: 'r1', email: 'avisos@ast.cl', enabled: true },
      { id: 'r2', email: 'off@ast.cl', enabled: false },
    ];
    h.rule = buildRule();
    h.fallbackRecipients = [{ email: 'no-deberia-usarse@ast.cl' }];

    await new AlertService().evaluateAndNotify(SESSION_ID, 'SESSION_CONNECTED', {});

    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['avisos@ast.cl'] })
    );
  });

  it('si la regla no tiene destinatarios, usa todos los activos del dueño', async () => {
    h.linkedRecipients = [];
    h.rule = buildRule();
    h.fallbackRecipients = [{ email: 'a@ast.cl' }, { email: 'b@ast.cl' }];

    await new AlertService().evaluateAndNotify(SESSION_ID, 'SESSION_CONNECTED', {});

    expect(prismaMock.emailRecipient.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1', enabled: true } })
    );
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['a@ast.cl', 'b@ast.cl'] })
    );
  });

  it('el canal INTERNAL_LOG escribe en la tabla de logs', async () => {
    h.rule = buildRule({ channels: ['INTERNAL_LOG'] });

    await new AlertService().evaluateAndNotify(SESSION_ID, 'RETRIES_EXHAUSTED', {});

    expect(prismaMock.log.create).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});
