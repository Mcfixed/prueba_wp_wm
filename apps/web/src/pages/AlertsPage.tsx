import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, RefreshCw, Bell, Pencil, Mail, Send } from 'lucide-react';
import { alertApi, sessionApi, emailApi, EmailRecipient } from '../services/api';
import { AlertRule, Session } from '../types';
import {
  ALERT_EVENT_OPTIONS,
  ALERT_CHANNEL_OPTIONS,
  alertEventLabel,
  alertChannelLabel,
} from '../constants/alerts';

const EMPTY_FORM = {
  sessionId: '',
  events: [] as string[],
  channels: [] as string[],
  recipientIds: [] as string[],
};

export function AlertsPage() {
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const { data: rules, isLoading } = useQuery({
    queryKey: ['alert-rules'],
    queryFn: () => alertApi.list(),
  });

  const { data: sessionsData } = useQuery({
    queryKey: ['sessions'],
    queryFn: () => sessionApi.list(),
  });

  const { data: recipients } = useQuery({
    queryKey: ['email-recipients'],
    queryFn: () => emailApi.recipients(),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['alert-rules'] });
    // Keep the "notificaciones activas" column of Correos notificables in sync.
    queryClient.invalidateQueries({ queryKey: ['email-recipients'] });
  };

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        events: form.events,
        channels: form.channels,
        recipientIds: form.channels.includes('EMAIL') ? form.recipientIds : [],
      };
      return editingId
        ? alertApi.update(editingId, payload)
        : alertApi.create({ sessionId: form.sessionId, ...payload });
    },
    onSuccess: () => {
      invalidate();
      closeModal();
    },
    onError: (err: any) => setError(err.message || 'No se pudo guardar la regla'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => alertApi.delete(id),
    onSuccess: invalidate,
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      alertApi.update(id, { enabled }),
    onSuccess: invalidate,
  });

  function openCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
    setShowModal(true);
  }

  function openEdit(rule: AlertRule) {
    setEditingId(rule.id);
    setForm({
      sessionId: rule.sessionId,
      events: rule.events || [],
      channels: rule.channels || [],
      recipientIds: (rule.recipients || []).map((r) => r.id),
    });
    setError(null);
    setShowModal(true);
  }

  function closeModal() {
    setShowModal(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
  }

  const toggleIn = (key: 'events' | 'channels' | 'recipientIds', value: string) => {
    setForm((f) => {
      const current = f[key];
      const next = current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value];

      // Al quitar el canal Email se limpian los destinatarios seleccionados.
      // OJO: `recipientIds` solo debe asignarse en ese caso. Si se asigna
      // siempre, sobreescribe el valor calculado para la propia clave
      // `recipientIds` (la última clave gana) y el checkbox nunca cambia.
      const clearingRecipients =
        key === 'channels' && value === 'EMAIL' && !next.includes('EMAIL');

      return {
        ...f,
        [key]: next,
        ...(clearingRecipients ? { recipientIds: [] } : {}),
      };
    });
  };

  const sessions = sessionsData?.data || [];
  const recipientList: EmailRecipient[] = recipients || [];
  const emailChannelSelected = form.channels.includes('EMAIL');
  const canSave = Boolean(form.sessionId) && form.events.length > 0 && form.channels.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Centro de Alertas</h1>
          <p className="text-sm text-gray-500 mt-1">
            Una regla puede escuchar <strong>varios eventos</strong> y notificar por varios canales.
          </p>
        </div>
        <button onClick={openCreate} className="btn-primary">
          <Plus size={18} />
          Nueva Regla
        </button>
      </div>

      {/* Modal crear/editar */}
      {showModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="card w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-semibold mb-4">
              {editingId ? 'Editar Regla de Alerta' : 'Nueva Regla de Alerta'}
            </h2>

            <div className="space-y-4">
              <div>
                <label className="label">Sesión</label>
                <select
                  className="input"
                  value={form.sessionId}
                  disabled={Boolean(editingId)}
                  onChange={(e) => setForm((f) => ({ ...f, sessionId: e.target.value }))}
                >
                  <option value="">Seleccionar sesión</option>
                  {sessions.map((s: Session) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {editingId && (
                  <p className="text-xs text-gray-400 mt-1">
                    La sesión no se puede cambiar; crea otra regla si necesitas otra sesión.
                  </p>
                )}
              </div>

              {/* Eventos (múltiples) */}
              <div>
                <label className="label">Eventos a notificar</label>
                <div className="space-y-2 mt-1">
                  {ALERT_EVENT_OPTIONS.map((opt) => (
                    <label key={opt.value} className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.events.includes(opt.value)}
                        onChange={() => toggleIn('events', opt.value)}
                        className="rounded border-gray-300 text-primary-600 focus:ring-primary-500 mt-0.5"
                      />
                      <span className="text-sm">
                        {opt.label}
                        <span className="block text-xs text-gray-400">{opt.description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Canales */}
              <div>
                <label className="label">Canales de notificación</label>
                <div className="space-y-2 mt-1">
                  {ALERT_CHANNEL_OPTIONS.map((ch) => (
                    <label key={ch.value} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.channels.includes(ch.value)}
                        onChange={() => toggleIn('channels', ch.value)}
                        className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                      />
                      <span className="text-sm">{ch.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Destinatarios (se eligen cuando el canal Email está activo) */}
              <div className="border border-gray-200 dark:border-gray-800 rounded-lg p-3">
                <label className="label flex items-center gap-2">
                  <Mail size={14} /> Destinatarios de este aviso
                </label>
                {!emailChannelSelected ? (
                  <p className="text-sm text-gray-500">
                    Marca el canal <strong>Email</strong> para poder elegir destinatarios.
                  </p>
                ) : recipientList.length === 0 ? (
                  <p className="text-sm text-amber-600">
                    No hay correos notificables. Agrégalos en “Correos notificables”.
                  </p>
                ) : (
                  <div className="space-y-2 mt-1">
                    {recipientList.map((r) => (
                      <label key={r.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.recipientIds.includes(r.id)}
                          onChange={() => toggleIn('recipientIds', r.id)}
                          className="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                        />
                        <span className="text-sm font-mono">{r.email}</span>
                        {!r.enabled && (
                          <span className="badge-warning text-xs">deshabilitado</span>
                        )}
                      </label>
                    ))}
                    <p className="text-xs text-gray-400">
                      Si no seleccionas ninguno, se envían a todos los correos activos.
                    </p>
                  </div>
                )}
              </div>

              {error && <p className="text-sm text-red-600">{error}</p>}

              <div className="flex gap-3 justify-end">
                <button onClick={closeModal} className="btn-secondary">
                  Cancelar
                </button>
                <button
                  onClick={() => saveMutation.mutate()}
                  className="btn-primary"
                  disabled={!canSave || saveMutation.isPending}
                >
                  {saveMutation.isPending ? 'Guardando...' : editingId ? 'Guardar cambios' : 'Crear'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Lista de reglas */}
      <div className="card">
        {isLoading ? (
          <div className="flex items-center justify-center h-40">
            <RefreshCw className="w-6 h-6 animate-spin text-gray-400" />
          </div>
        ) : !rules || rules.length === 0 ? (
          <div className="text-center py-12 text-gray-500">
            <Bell className="w-12 h-12 mx-auto mb-3 text-gray-300" />
            <p>No hay reglas de alerta configuradas</p>
            <p className="text-sm">Crea una regla para recibir notificaciones</p>
          </div>
        ) : (
          <div className="space-y-3">
            {rules.map((rule: AlertRule) => (
              <div
                key={rule.id}
                className="flex items-start justify-between gap-4 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-3 flex-wrap">
                    <span className="font-medium">{rule.session?.name || 'Unknown'}</span>
                    {rule.enabled ? (
                      <span className="badge-success text-xs">activa</span>
                    ) : (
                      <span className="badge-neutral text-xs">inactiva</span>
                    )}
                  </div>

                  {/* Eventos */}
                  <div className="flex flex-wrap gap-2 mt-2">
                    {(rule.events || []).map((ev) => (
                      <span key={ev} className="badge-info text-xs">
                        {alertEventLabel(ev)}
                      </span>
                    ))}
                  </div>

                  {/* Canales (+ destinatarios si es email) */}
                  <div className="flex flex-wrap items-center gap-2 mt-2 text-xs text-gray-500">
                    <span className="flex items-center gap-1">
                      <Send size={12} /> {(rule.channels || []).map(alertChannelLabel).join(', ')}
                    </span>
                    {rule.channels?.includes('EMAIL') && (
                      <span className="flex items-center gap-1">
                        <Mail size={12} />
                        {rule.recipients && rule.recipients.length > 0
                          ? rule.recipients.map((r) => r.email).join(', ')
                          : 'todos los correos activos'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={() =>
                        toggleMutation.mutate({ id: rule.id, enabled: !rule.enabled })
                      }
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-gray-200 peer-checked:bg-primary-600 rounded-full peer relative after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-full" />
                  </label>
                  <button
                    onClick={() => openEdit(rule)}
                    className="btn-ghost p-2"
                    title="Editar regla"
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    onClick={() => deleteMutation.mutate(rule.id)}
                    className="btn-ghost p-2 text-red-600"
                    title="Eliminar regla"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
