import { Boom } from '@hapi/boom';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  WASocket,
  BaileysEventMap,
} from '@whiskeysockets/baileys';
import path from 'path';
import fs from 'fs/promises';
import QRCode from 'qrcode';
import { prisma } from '../database/prisma';
import { redis } from '../redis';
import { logger } from '../logger';
import { config } from '../../config';
import { emitToSession, broadcast } from '../websocket';
import { encryptData, decryptData } from '../crypto';
import { AlertService } from '../alerts/AlertService';
import { shouldAlertReconnect, downtimeSeconds } from '../alerts/reconnectPolicy';

interface ActiveSession {
  socket: WASocket;
  name: string;
  qrCode: string | null;
  state: string;
  retries: number;
  closing?: boolean;
  /** Momento en que se cayó la conexión (para medir el downtime). */
  disconnectedAt?: number;
  /** Timer que alerta "caído" si la sesión no vuelve dentro del umbral. */
  disconnectAlertTimer?: NodeJS.Timeout;
  /** Evita alertar "caído" más de una vez por la misma caída. */
  downAlerted?: boolean;
}

export class SessionManager {
  private sessions: Map<string, ActiveSession> = new Map();
  private alertService: AlertService;

  constructor() {
    this.alertService = new AlertService();
  }

  /** Safe session update - catches "record not found" errors */
  private async safeUpdate(sessionId: string, data: any): Promise<void> {
    try {
      await prisma.session.update({ where: { id: sessionId }, data });
    } catch (error: any) {
      if (error?.code === 'P2025') {
        logger.warn({ sessionId }, 'Session not found in DB, skipping update');
        return;
      }
      throw error;
    }
  }

  async connectSession(sessionId: string, sessionName: string): Promise<string | null> {
    const sessionDir = path.join(config.baileys.sessionDir, sessionId);
    
    // Close old socket if exists (mark as closing to avoid reconnect loop)
    let carryOver: Partial<ActiveSession> = {};
    if (this.sessions.has(sessionId)) {
      const existing = this.sessions.get(sessionId)!;
      // Preserve downtime tracking across the reconnection so the alert policy
      // can measure how long the session was actually down.
      carryOver = {
        disconnectedAt: existing.disconnectedAt,
        disconnectAlertTimer: existing.disconnectAlertTimer,
        downAlerted: existing.downAlerted,
      };
      existing.closing = true;
      try { existing.socket.end(new Error('Reconnecting')); } catch { /* ignore */ }
      this.sessions.delete(sessionId);
      logger.info({ sessionId }, 'Closed existing socket');
    }
    
    // Check current state: only clean for LOGGED_OUT
    const currentSession = await prisma.session.findUnique({ where: { id: sessionId } });
    const isLoggedOut = currentSession?.state === 'LOGGED_OUT';
    
    if (isLoggedOut) {
      logger.info({ sessionId }, 'Session was logged out, starting fresh');
      try { await fs.rm(sessionDir, { recursive: true, force: true }); } catch { /* ignore */ }
      await prisma.sessionCredential.deleteMany({ where: { sessionId } });
      await this.safeUpdate(sessionId, { state: 'CREATED', qrCode: null, phoneNumber: null });
    }

    await fs.mkdir(sessionDir, { recursive: true });

    // Restore credentials from DB for all states except LOGGED_OUT
    if (!isLoggedOut) {
      await this.restoreCredentials(sessionId, sessionDir);
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);

    const { version, isLatest } = await fetchLatestBaileysVersion();
    logger.info({ sessionId, version, isLatest }, 'Using Baileys version');

    // Wrap socket creation in try-catch to handle Node.js compatibility issues
    let socket: WASocket;
    try {
      socket = makeWASocket({
        version,
        auth: state,
        printQRInTerminal: false,
        syncFullHistory: false,
        markOnlineOnConnect: true,
      });
    } catch (error) {
      logger.error({ sessionId, error }, 'Failed to create Baileys socket');
      await this.safeUpdate(sessionId, { state: 'ERROR', qrCode: null });
      broadcast('session:state', { sessionId, state: 'ERROR' });
      return null;
    }

    // Note: DO NOT call removeAllListeners here - it would remove Baileys' own
    // internal handlers and break the connection. Old socket listeners are
    // cleaned up when the old socket is garbage collected (removed from Map).

    let qrCodeValue: string | null = null;

    // Handle connection updates
    socket.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      logger.debug({ sessionId, connection, hasQr: !!qr }, 'Baileys connection.update');

      try {
      if (qr) {
        // Convert QR text to image data URL for the frontend
        let qrImageUrl: string | null = null;
        try {
          qrImageUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
        } catch {
          qrImageUrl = null;
        }

        qrCodeValue = qrImageUrl;
        this.sessions.set(sessionId, { ...this.sessions.get(sessionId)!, qrCode: qrImageUrl });

        // Update session state and QR in DB
        await this.safeUpdate(sessionId, { state: 'WAITING_QR', qrCode: qr });

        emitToSession(sessionId, 'session:qr', { sessionId, qrCode: qrImageUrl });
        broadcast('session:state', { sessionId, state: 'WAITING_QR' });

        // Alert
        await this.alertService.evaluateAndNotify(sessionId, 'QR_GENERATED', { qrCode: qr });
      }

      if (connection === 'open') {
        const activeSession = this.sessions.get(sessionId);

        // Downtime: si venimos de una caída, cuánto duró (null = conexión inicial).
        const downtimeMs = activeSession?.disconnectedAt
          ? Date.now() - activeSession.disconnectedAt
          : null;
        if (activeSession?.disconnectAlertTimer) {
          clearTimeout(activeSession.disconnectAlertTimer);
        }

        this.sessions.set(sessionId, {
          ...activeSession!,
          state: 'CONNECTED',
          qrCode: null,
          retries: 0,
          disconnectedAt: undefined,
          disconnectAlertTimer: undefined,
          downAlerted: false,
        });

        // Get phone number from Baileys auth state
        let phoneNumber: string | null = null;
        try {
          phoneNumber = socket.authState.creds?.me?.id?.split(':')[0] || null;
        } catch { /* ignore */ }

        await this.safeUpdate(sessionId, {
          state: 'CONNECTED',
          phoneNumber,
          qrCode: null,
          lastConnectionAt: new Date(),
          lastActivityAt: new Date(),
        });

        emitToSession(sessionId, 'session:connected', { sessionId });
        broadcast('session:state', { sessionId, state: 'CONNECTED' });
        // Notify listeners (e.g. the message queue) so pending messages are
        // drained as soon as the session is back online.
        dispatchSessionConnected(sessionId);

        // Solo alertamos reconexiones que realmente importaron (caída >= umbral).
        // Una conexión inicial (p. ej. tras reiniciar el backend) o un "blip"
        // que reconecta en segundos NO generan alerta ni correo.
        if (shouldAlertReconnect(downtimeMs, config.alerts.minDowntimeMs)) {
          await this.alertService.evaluateAndNotify(sessionId, 'SESSION_CONNECTED', {
            downtimeSeconds: downtimeSeconds(downtimeMs),
            recoveredAt: new Date().toISOString(),
          });
        } else {
          logger.debug(
            { sessionId, downtimeMs, minDowntimeMs: config.alerts.minDowntimeMs },
            downtimeMs === null
              ? 'Initial connect: SESSION_CONNECTED alert skipped'
              : 'Quick reconnect: SESSION_CONNECTED alert skipped'
          );
        }

        logger.info({ sessionId, phoneNumber, downtimeMs }, 'Session connected');
        
        // Save credentials after successful connection
        await saveCreds();
        await this.persistCredentials(sessionId, sessionDir);
      }

      if (connection === 'close') {
        // Skip if manually closed for reconnection
        const activeSession = this.sessions.get(sessionId);
        if (activeSession?.closing) {
          logger.info({ sessionId }, 'Socket closed manually, skipping reconnect handler');
          this.sessions.delete(sessionId);
          return;
        }

        // Extract disconnect reason - handle both Boom and regular Error
        let reason: number | undefined;
        let errorMsg = 'unknown';

        if (lastDisconnect?.error) {
          errorMsg = lastDisconnect.error.message || String(lastDisconnect.error);
          // Try Boom structure first, then fallback to statusCode directly
          const boomError = lastDisconnect.error as Boom;
          reason = boomError?.output?.statusCode ?? (lastDisconnect.error as any)?.statusCode ?? undefined;
        }

        logger.warn({ sessionId, reason, errorMsg }, 'Session connection closed');

        // Clean up session files for a fresh start
        const cleanSessionDir = async () => {
          try {
            await fs.rm(sessionDir, { recursive: true, force: true });
            await fs.mkdir(sessionDir, { recursive: true });
          } catch { /* ignore */ }
        };

        if (reason === DisconnectReason.loggedOut) {
          logger.warn({ sessionId, errorMsg }, 'Session logged out');
          await this.safeUpdate(sessionId, { state: 'LOGGED_OUT', qrCode: null, phoneNumber: null });

          // Remove credentials from DB and clean files
          await prisma.sessionCredential.deleteMany({ where: { sessionId } });
          await cleanSessionDir();

          this.sessions.delete(sessionId);
          broadcast('session:state', { sessionId, state: 'LOGGED_OUT' });
          await this.alertService.evaluateAndNotify(sessionId, 'SESSION_DISCONNECTED', { reason: 'logged_out', errorMsg });
        } else {
          // All other reasons (connectionLost, connectionClosed, unavailableService 503, etc.)
          // → auto reconnect. Only loggedOut is excluded.
          const retries = (activeSession?.retries || 0) + 1;
          if (retries <= config.baileys.maxReconnectRetries) {
            logger.info({ sessionId, reason, retries, maxRetries: config.baileys.maxReconnectRetries }, 'Reconnecting session');

            await this.safeUpdate(sessionId, { state: 'RECONNECTING' });

            // Si no vuelve dentro del umbral, alertamos la caída (una sola vez).
            const disconnectAlertTimer = setTimeout(() => {
              const current = this.sessions.get(sessionId);
              if (current && current.state !== 'CONNECTED' && !current.downAlerted) {
                this.sessions.set(sessionId, { ...current, downAlerted: true });
                void this.alertService
                  .evaluateAndNotify(sessionId, 'SESSION_DISCONNECTED', {
                    reason,
                    errorMsg,
                    stillDownSeconds: downtimeSeconds(config.alerts.minDowntimeMs),
                  })
                  .catch(() => {});
              }
            }, config.alerts.minDowntimeMs);
            disconnectAlertTimer.unref?.();

            if (activeSession) {
              if (activeSession.disconnectAlertTimer) {
                clearTimeout(activeSession.disconnectAlertTimer);
              }
              this.sessions.set(sessionId, {
                ...activeSession,
                retries,
                state: 'RECONNECTING',
                disconnectedAt: activeSession.disconnectedAt ?? Date.now(),
                disconnectAlertTimer,
                downAlerted: false,
              });
            }

            broadcast('session:state', { sessionId, state: 'RECONNECTING' });

            setTimeout(() => {
              // Run the reconnect in background; never let a failed reconnect
              // become an unhandled rejection that could kill the process.
              this.connectSession(sessionId, sessionName).catch((error: any) => {
                logger.error({ sessionId, error }, 'Reconnect attempt failed');
              });
            }, config.baileys.reconnectInterval);
          } else {
            logger.error({ sessionId, reason, errorMsg }, 'Reconnect retries exhausted');
            // Keep session files on disk so manual reconnect works without re-scanning QR
            await this.safeUpdate(sessionId, { state: 'DISCONNECTED', qrCode: null });
            this.sessions.delete(sessionId);
            broadcast('session:state', { sessionId, state: 'DISCONNECTED' });
            await this.alertService.evaluateAndNotify(sessionId, 'RETRIES_EXHAUSTED', { retries, errorMsg });
          }
        }
      }
      } catch (error: any) {
        // Never let an error in this async event handler escape: an escaped
        // rejection here would crash the whole backend.
        logger.error({ sessionId, error }, 'Error handling Baileys connection.update');
      }
    });

    // Handle credentials update
    socket.ev.on('creds.update', async () => {
      try {
        logger.debug({ sessionId }, 'creds.update');
        await saveCreds();
        await this.persistCredentials(sessionId, sessionDir);
      } catch (error: any) {
        logger.error({ sessionId, error }, 'Error persisting Baileys creds');
      }
    });

    // Handle messages
    socket.ev.on('messages.upsert', async ({ messages }) => {
      try {
        await this.safeUpdate(sessionId, { lastActivityAt: new Date() });
        await prisma.event.createMany({
          data: messages.map((msg: any) => ({
            sessionId,
            type: 'messages.upsert',
            data: {
              messageId: msg.key?.id,
              from: msg.key?.remoteJid,
              hasText: !!msg.message?.conversation,
            },
          })),
          skipDuplicates: true,
        }).catch(() => {});
      } catch (error: any) {
        logger.error({ sessionId, error }, 'Error handling Baileys messages.upsert');
      }
    });

    // Register other event handlers
    this.registerEventHandlers(socket, sessionId);

    this.sessions.set(sessionId, {
      socket,
      name: sessionName,
      qrCode: qrCodeValue,
      state: 'CONNECTING',
      retries: 0,
      // Keep the downtime info so a long outage still alerts on recovery.
      ...carryOver,
    });

    await this.safeUpdate(sessionId, { state: 'CONNECTING' });

    broadcast('session:state', { sessionId, state: 'CONNECTING' });

    // Wait a bit for QR to be generated (up to 5s)
    for (let i = 0; i < 50; i++) {
      if (qrCodeValue) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    return qrCodeValue;
  }

  async disconnectSession(sessionId: string): Promise<void> {
    const active = this.sessions.get(sessionId);
    if (active) {
      active.closing = true; // Prevent reconnect loop
      if (active.disconnectAlertTimer) {
        clearTimeout(active.disconnectAlertTimer);
      }
      active.socket.end(new Error('Manual disconnect'));
      this.sessions.delete(sessionId);
    }

    // Fire alert BEFORE cleaning up
    await this.alertService.evaluateAndNotify(sessionId, 'SESSION_DISCONNECTED', {
      reason: 'manual_disconnect',
    });

    // Clean session directory
    const sessionDir = path.join(config.baileys.sessionDir, sessionId);
    try {
      await fs.rm(sessionDir, { recursive: true, force: true });
    } catch { /* ignore */ }

    // Reset to CREATED so it can reconnect fresh
    await this.safeUpdate(sessionId, { state: 'CREATED', qrCode: null });

    // Remove stored credentials
    await prisma.sessionCredential.deleteMany({ where: { sessionId } });

    broadcast('session:state', { sessionId, state: 'CREATED' });
    logger.info({ sessionId }, 'Session disconnected and reset');
  }

  async restartSession(sessionId: string, sessionName: string): Promise<void> {
    await this.disconnectSession(sessionId);
    // Small delay before reconnecting
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await this.connectSession(sessionId, sessionName);
  }

  getSessionQr(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.qrCode || null;
  }

  getSessionState(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.state || null;
  }

  /**
   * Send a text message through a connected session.
   */
  async sendMessage(sessionId: string, to: string, text: string, type?: string): Promise<any> {
    const active = this.sessions.get(sessionId);
    if (!active || active.state !== 'CONNECTED') {
      throw new Error('Session not connected');
    }

    // Build the JID based on destination type
    let jid: string;
    if (to.includes('@')) {
      jid = to;
    } else if (type === 'group' || /^\d{15,}$/.test(to)) {
      // Auto-detect groups: purely numeric IDs with 15+ digits are WhatsApp groups
      jid = `${to}@g.us`;
    } else {
      jid = `${to}@s.whatsapp.net`;
    }
    const result = await active.socket.sendMessage(jid, { text });
    
    logger.info({ sessionId, to: jid, text: text.substring(0, 50) }, 'Message sent');
    
    // Log the event
    await prisma.event.create({
      data: {
        sessionId,
        type: 'message.sent',
        data: { to: jid, text: text.substring(0, 500), id: result?.key?.id },
      },
    });

    return result;
  }

  /**
   * Get recent contacts from database events for a session.
   */
  async getRecentContacts(sessionId: string): Promise<any[]> {
    try {
      const events = await prisma.event.findMany({
        where: { sessionId, type: 'messages.upsert' },
        orderBy: { timestamp: 'desc' },
        take: 100,
        distinct: ['data'],
      });

      const contactsMap = new Map<string, any>();
      for (const ev of events) {
        const data = ev.data as any;
        const from = data?.from;
        if (from && !from.includes('@broadcast') && !from.includes('status')) {
          contactsMap.set(from, {
            jid: from,
            name: from.split('@')[0],
            lastMessage: data?.hasText ? data.hasText : '',
            lastSeen: ev.timestamp,
          });
        }
      }
      return Array.from(contactsMap.values()).slice(0, 50);
    } catch (error) {
      logger.error({ sessionId, error }, 'Failed to get contacts');
      return [];
    }
  }

  /**
   * Get all connected sessions list (id + name)
   */
  getConnectedSessions(): { id: string; name: string }[] {
    const result: { id: string; name: string }[] = [];
    for (const [id, session] of this.sessions.entries()) {
      if (session.state === 'CONNECTED') {
        result.push({ id, name: session.name });
      }
    }
    return result;
  }

  // Restore all sessions on server start
  async restoreAllSessions(): Promise<void> {
    try {
      const sessions = await prisma.session.findMany({
        where: { state: { in: ['CONNECTED', 'CONNECTING', 'RECONNECTING', 'WAITING_QR', 'DISCONNECTED'] } },
      });

      logger.info({ count: sessions.length }, 'Restoring sessions after restart');

      for (const session of sessions) {
        try {
          await this.connectSession(session.id, session.name);
          // Stagger reconnections to avoid rate limiting
          await new Promise((resolve) => setTimeout(resolve, 2000));
        } catch (error) {
          logger.error({ sessionId: session.id, error }, 'Failed to restore session');
        }
      }
    } catch (error) {
      logger.error({ error }, 'Failed to restore sessions');
    }
  }

  private registerEventHandlers(socket: WASocket, sessionId: string): void {
    const handlers: Partial<Record<keyof BaileysEventMap, (data: any) => void>> = {
      'messages.update': async (data) => {
        await this.logEvent(sessionId, 'messages.update', data);
        // Notify listeners (e.g. the message queue) for delivery confirmation.
        dispatchMessageReceipts(sessionId, data);
      },
      'messages.delete': async (data) => {
        await this.logEvent(sessionId, 'messages.delete', data);
      },
      'chats.update': async (data) => {
        await this.logEvent(sessionId, 'chats.update', data);
      },
      'contacts.update': async (data) => {
        await this.logEvent(sessionId, 'contacts.update', data);
      },
      'presence.update': async (data) => {
        // Don't log every presence update to avoid DB spam
        emitToSession(sessionId, 'session:presence', data);
      },
      'groups.update': async (data) => {
        await this.logEvent(sessionId, 'groups.update', data);
      },
    };

    for (const [event, handler] of Object.entries(handlers)) {
      (socket.ev as any).on(event, handler);
    }
  }

  private async logEvent(sessionId: string, type: string, data: any): Promise<void> {
    try {
      await prisma.event.create({
        data: { sessionId, type, data },
      });
    } catch (error) {
      logger.error({ sessionId, type, error }, 'Failed to log event');
    }
  }

  private async persistCredentials(sessionId: string, sessionDir: string): Promise<void> {
    try {
      const credPath = path.join(sessionDir, 'creds.json');
      const credData = await fs.readFile(credPath);
      const { encrypted, iv, tag } = encryptData(credData.toString());

      await prisma.sessionCredential.upsert({
        where: { sessionId },
        update: { data: Buffer.from(encrypted, 'hex'), iv, tag },
        create: { sessionId, data: Buffer.from(encrypted, 'hex'), iv, tag },
      });

      logger.debug({ sessionId }, 'Credentials persisted');
    } catch (error) {
      logger.error({ sessionId, error }, 'Failed to persist credentials');
    }
  }

  private async restoreCredentials(sessionId: string, sessionDir: string): Promise<void> {
    try {
      const cred = await prisma.sessionCredential.findUnique({
        where: { sessionId },
      });

      if (cred) {
        const credPath = path.join(sessionDir, 'creds.json');
        const decrypted = decryptData(cred.data.toString('hex'), cred.iv, cred.tag);
        await fs.writeFile(credPath, decrypted);
        logger.debug({ sessionId }, 'Credentials restored from DB');
      }
    } catch (error) {
      logger.error({ sessionId, error }, 'Failed to restore credentials');
    }
  }
}

let sessionManager: SessionManager;

export function getSessionManager(): SessionManager {
  if (!sessionManager) {
    sessionManager = new SessionManager();
  }
  return sessionManager;
}

// ──────────────────────────────────────────────
// Session listeners (one-way: SessionManager never imports the consumers,
// so there are no circular dependencies).
// ──────────────────────────────────────────────
type ConnectedListener = (sessionId: string) => void;
type ReceiptsListener = (sessionId: string, receipts: any[]) => void;

const connectedListeners: ConnectedListener[] = [];
const receiptsListeners: ReceiptsListener[] = [];

/** Register a callback invoked every time a session becomes CONNECTED. */
export function onSessionConnected(listener: ConnectedListener): void {
  connectedListeners.push(listener);
}

/** Register a callback invoked with Baileys `messages.update` receipts. */
export function onMessageReceipts(listener: ReceiptsListener): void {
  receiptsListeners.push(listener);
}

function dispatchSessionConnected(sessionId: string): void {
  for (const listener of connectedListeners) {
    try {
      listener(sessionId);
    } catch (error) {
      logger.error({ sessionId, error }, 'Session connected listener error');
    }
  }
}

function dispatchMessageReceipts(sessionId: string, receipts: any[]): void {
  for (const listener of receiptsListeners) {
    try {
      listener(sessionId, receipts);
    } catch (error) {
      logger.error({ sessionId, error }, 'Message receipts listener error');
    }
  }
}
