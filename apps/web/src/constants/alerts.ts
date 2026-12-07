import { AlertEvent, AlertChannel } from '../types';

/**
 * Eventos que el backend realmente emite hoy.
 * (No se listan eventos que nunca se disparan para no crear reglas muertas.)
 */
export const ALERT_EVENT_OPTIONS: { value: AlertEvent; label: string; description: string }[] = [
  {
    value: AlertEvent.SESSION_DISCONNECTED,
    label: 'Desconexión',
    description:
      'La sesión se desconectó, cerró sesión, o lleva más de 1 min caída sin reconectar',
  },
  {
    value: AlertEvent.SESSION_CONNECTED,
    label: 'Reconexión',
    description: 'La sesión volvió a conectarse tras una caída de más de 1 min',
  },
  {
    value: AlertEvent.QR_GENERATED,
    label: 'QR generado',
    description: 'Se generó un QR nuevo para vincular la sesión',
  },
  {
    value: AlertEvent.RETRIES_EXHAUSTED,
    label: 'Reintentos agotados',
    description: 'Se agotaron los reintentos de reconexión',
  },
  {
    value: AlertEvent.MESSAGE_FAILED,
    label: 'Mensaje fallido',
    description: 'Un mensaje no se pudo enviar tras agotar los reintentos',
  },
];

export const ALERT_EVENT_LABELS: Record<string, string> = ALERT_EVENT_OPTIONS.reduce(
  (acc, opt) => ({ ...acc, [opt.value]: opt.label }),
  {}
);

export function alertEventLabel(event: string): string {
  return ALERT_EVENT_LABELS[event] ?? event;
}

export const ALERT_CHANNEL_OPTIONS: { value: AlertChannel; label: string }[] = [
  { value: AlertChannel.EMAIL, label: 'Email' },
  { value: AlertChannel.SOCKET, label: 'Socket.io (tiempo real)' },
  { value: AlertChannel.INTERNAL_LOG, label: 'Log interno' },
  { value: AlertChannel.WEBHOOK, label: 'Webhook' },
];

export const ALERT_CHANNEL_LABELS: Record<string, string> = ALERT_CHANNEL_OPTIONS.reduce(
  (acc, opt) => ({ ...acc, [opt.value]: opt.label }),
  {}
);

export function alertChannelLabel(channel: string): string {
  return ALERT_CHANNEL_LABELS[channel] ?? channel;
}
