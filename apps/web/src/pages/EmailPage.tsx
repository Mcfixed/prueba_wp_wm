import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Mail, Plus, Trash2, RefreshCw, BellRing, Info, Send } from 'lucide-react';
import { emailApi, EmailRecipient } from '../services/api';
import { alertEventLabel } from '../constants/alerts';

export function EmailPage() {
  const [newEmail, setNewEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const queryClient = useQueryClient();

  const { data: sender } = useQuery({
    queryKey: ['email-sender'],
    queryFn: () => emailApi.sender(),
  });

  const { data: recipients, isLoading } = useQuery({
    queryKey: ['email-recipients'],
    queryFn: () => emailApi.recipients(),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['email-recipients'] });
    queryClient.invalidateQueries({ queryKey: ['alert-rules'] });
  };

  const addMutation = useMutation({
    mutationFn: () => emailApi.addRecipient(newEmail.trim()),
    onSuccess: () => {
      setNewEmail('');
      setError(null);
      invalidate();
    },
    onError: (err: any) => setError(err.message || 'No se pudo agregar el correo'),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      emailApi.setRecipientEnabled(id, enabled),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => emailApi.deleteRecipient(id),
    onSuccess: invalidate,
  });

  const testMutation = useMutation({
    mutationFn: (to?: string) => emailApi.sendTest(to),
    onSuccess: (data) => {
      setTestResult({ ok: true, message: `Correo de prueba enviado a ${data.to.join(', ')}` });
      window.setTimeout(() => setTestResult(null), 6000);
    },
    onError: (err: any) => {
      setTestResult({ ok: false, message: err.message || 'No se pudo enviar el correo de prueba' });
    },
  });

  const list: EmailRecipient[] = recipients || [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Correos notificables</h1>
        <p className="text-sm text-gray-500 mt-1">
          Destinatarios que reciben los avisos del sistema.
        </p>
      </div>

      {/* Remitente: solo lectura, se define en el backend (.env) */}
      <div className="card flex items-center gap-4 max-w-3xl">
        <div className="w-10 h-10 rounded-lg bg-primary-50 dark:bg-primary-950 flex items-center justify-center shrink-0">
          <Mail size={20} className="text-primary-600" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-xs uppercase tracking-wide text-gray-500">Correo que envía</div>
          <div className="font-mono text-sm truncate">
            {sender?.sender || <span className="text-red-600">no configurado</span>}
          </div>
        </div>
        {sender && !sender.configured && (
          <span className="badge-error text-xs">SMTP sin configurar en .env</span>
        )}
        <button
          className="btn-secondary shrink-0"
          onClick={() => testMutation.mutate(undefined)}
          disabled={testMutation.isPending}
          title="Envía un correo de prueba a los destinatarios activos (o al remitente)"
        >
          <Send size={16} />
          {testMutation.isPending ? 'Enviando…' : 'Probar SMTP'}
        </button>
        <span className="text-xs text-gray-400 flex items-center gap-1 shrink-0">
          <Info size={14} /> definido en el backend
        </span>
      </div>

      {testResult && (
        <div
          className={
            'max-w-3xl p-3 rounded-lg text-sm ' +
            (testResult.ok
              ? 'bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300'
              : 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300')
          }
        >
          {testResult.ok ? '✅ ' : '❌ '}
          {testResult.message}
        </div>
      )}

      {/* Agregar destinatario */}
      <div className="card max-w-3xl">
        <label className="label">Agregar destinatario</label>
        <div className="flex gap-3">
          <input
            className="input flex-1"
            placeholder="avisos@ast.cl"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && newEmail.trim() && addMutation.mutate()}
          />
          <button
            className="btn-primary"
            disabled={!newEmail.trim() || addMutation.isPending}
            onClick={() => addMutation.mutate()}
          >
            <Plus size={16} />
            {addMutation.isPending ? 'Agregando…' : 'Agregar'}
          </button>
        </div>
        {error && <p className="text-sm text-red-600 mt-2">{error}</p>}
      </div>

      {/* Tabla de destinatarios y sus notificaciones activas */}
      <div className="card p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-gray-500 border-b border-gray-200 dark:border-gray-800">
                <th className="px-4 py-3 font-medium">Correo</th>
                <th className="px-4 py-3 font-medium">Notificaciones activas</th>
                <th className="px-4 py-3 font-medium">Estado</th>
                <th className="px-4 py-3 font-medium text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {isLoading ? (
                <tr>
                  <td colSpan={4}>
                    <div className="flex items-center justify-center h-32">
                      <RefreshCw className="w-5 h-5 animate-spin text-gray-400" />
                    </div>
                  </td>
                </tr>
              ) : list.length === 0 ? (
                <tr>
                  <td colSpan={4}>
                    <div className="text-center py-12 text-gray-500">
                      <BellRing className="w-10 h-10 mx-auto mb-3 text-gray-300" />
                      <p>No hay correos notificables</p>
                      <p className="text-sm">
                        Agrega uno arriba y luego asígnalo en una regla de Alertas
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                list.map((r) => (
                  <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50 align-top">
                    <td className="px-4 py-3 font-mono text-xs whitespace-nowrap">{r.email}</td>
                    <td className="px-4 py-3">
                      {r.notifications.length === 0 ? (
                        <span className="text-xs text-gray-400">Sin notificaciones asignadas</span>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {r.notifications.map((n) => (
                            <span
                              key={n.ruleId}
                              className={
                                (n.fallback ? 'badge-warning' : 'badge-neutral') + ' text-xs'
                              }
                              title={
                                n.fallback
                                  ? 'La regla no tiene destinatarios asignados: se envía a todos los correos activos'
                                  : undefined
                              }
                            >
                              {n.sessionName}: {n.events.map(alertEventLabel).join(', ')}
                              {n.fallback && ' · todos'}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          onChange={() => toggleMutation.mutate({ id: r.id, enabled: !r.enabled })}
                          className="sr-only peer"
                        />
                        <div className="w-9 h-5 bg-gray-200 peer-checked:bg-primary-600 rounded-full peer relative after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-full" />
                      </label>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => testMutation.mutate(r.email)}
                        className="btn-ghost p-2"
                        title={`Enviar correo de prueba a ${r.email}`}
                        disabled={testMutation.isPending}
                      >
                        <Send size={16} />
                      </button>
                      <button
                        onClick={() => deleteMutation.mutate(r.id)}
                        className="btn-ghost p-2 text-red-600"
                        title="Eliminar"
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
