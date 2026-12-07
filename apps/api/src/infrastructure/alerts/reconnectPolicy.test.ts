import { describe, expect, it } from 'vitest';
import { shouldAlertReconnect, downtimeSeconds } from './reconnectPolicy';

describe('reconnectPolicy', () => {
  const MIN = 60_000;

  it('no alerta una conexión inicial (sin caída previa)', () => {
    // P. ej. al reiniciar el backend: restaurar la sesión no es una reconexión.
    expect(shouldAlertReconnect(null, MIN)).toBe(false);
  });

  it('no alerta un "blip" que reconecta antes del umbral', () => {
    // Caso real del 22-sep: 428 a las 14:38:45 y reconectado a las 14:38:56 (11s).
    expect(shouldAlertReconnect(11_000, MIN)).toBe(false);
    expect(shouldAlertReconnect(59_999, MIN)).toBe(false);
    expect(shouldAlertReconnect(0, MIN)).toBe(false);
  });

  it('sí alerta cuando la caída alcanza o supera el umbral', () => {
    expect(shouldAlertReconnect(60_000, MIN)).toBe(true);
    expect(shouldAlertReconnect(5 * 60_000, MIN)).toBe(true);
  });

  it('respeta un umbral distinto (configurable)', () => {
    expect(shouldAlertReconnect(10_000, 5_000)).toBe(true);
    expect(shouldAlertReconnect(4_999, 5_000)).toBe(false);
  });

  it('downtimeSeconds redondea y maneja null', () => {
    expect(downtimeSeconds(null)).toBeNull();
    expect(downtimeSeconds(11_400)).toBe(11);
    expect(downtimeSeconds(60_000)).toBe(60);
  });
});
