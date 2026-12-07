/**
 * Política de alertas de reconexión.
 *
 * El socket de WhatsApp se cierra y reabre con frecuencia (reason 428/515:
 * "Connection Terminated", "restart required"). Alertar cada reconexión llena
 * de correos y confunde: se recibe un "SESSION_CONNECTED" sin que haya habido
 * un "SESSION_DISCONNECTED" visible.
 *
 * Reglas:
 *  - Conexión inicial (sin caída previa, p. ej. tras reiniciar el backend) → NO alerta.
 *  - Caída breve ("blip") que se recupera antes de `minDowntimeMs` → NO alerta.
 *  - Caída que llega a `minDowntimeMs` sin volver → alerta `SESSION_DISCONNECTED`.
 *  - Recuperación después de superar `minDowntimeMs` → alerta `SESSION_CONNECTED`.
 *
 * @param downtimeMs tiempo caído en ms, o `null` si no hubo caída previa.
 * @param minDowntimeMs umbral mínimo para considerar la caída relevante.
 */
export function shouldAlertReconnect(downtimeMs: number | null, minDowntimeMs: number): boolean {
  return downtimeMs !== null && downtimeMs >= minDowntimeMs;
}

/** Segundos redondeados (para mostrar en la alerta). */
export function downtimeSeconds(downtimeMs: number | null): number | null {
  return downtimeMs === null ? null : Math.round(downtimeMs / 1000);
}
