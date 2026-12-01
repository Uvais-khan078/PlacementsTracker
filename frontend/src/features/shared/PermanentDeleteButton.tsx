import { useState } from 'react';
import { apiRequest } from '../../lib/api';

export type DeletableTable = 'companies' | 'contacts' | 'leads' | 'communications' | 'followups' | 'opportunities' | 'academic_confirmations' | 'students' | 'applications' | 'interviews' | 'templates' | 'meeting_notes' | 'documents';

export default function PermanentDeleteButton({ table, id, label, isSuperAdmin, onDeleted }: {
  table: DeletableTable;
  id: string;
  label: string;
  isSuperAdmin: boolean;
  onDeleted: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!isSuperAdmin) return null;

  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      const preview = await apiRequest<{ counts: Record<string, number> }>(`/records/${table}/${encodeURIComponent(id)}/permanent-delete-preview`);
      const detailLines = Object.entries(preview.counts).map(([kind, count]) => `• ${count} ${kind.replaceAll('_', ' ')}`).join('\n');
      const warning = `PERMANENT DELETION WARNING\n\n“${label}” will be permanently deleted${detailLines ? ` along with these linked records/files:\n\n${detailLines}` : '.'}\n\nThis cannot be undone.`;
      if (!window.confirm(warning)) return;
      if (window.prompt('To permanently delete the record and all listed linked data, type DELETE:') !== 'DELETE') return;
      await apiRequest(`/records/${table}/${encodeURIComponent(id)}/permanently`, {
        method: 'DELETE',
        body: JSON.stringify({ confirm_permanent_delete: true, confirm_cascade_counts: preview.counts }),
      });
      await onDeleted();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Permanent deletion failed.');
    } finally {
      setBusy(false);
    }
  };

  return <span className="permanent-delete-control">
    <button className="danger-button compact" type="button" onClick={() => void remove()} disabled={busy}>
      {busy ? 'Deleting…' : 'Delete permanently'}
    </button>
    {error && <small className="inline-error">{error}</small>}
  </span>;
}
