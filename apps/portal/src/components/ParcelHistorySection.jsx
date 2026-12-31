/**
 * ParcelHistorySection
 *
 * Lazy-loaded collapsible section showing the full audit trail for a parcel.
 * Fetches from GET /api/portal/vineyards/:id/history on first expand.
 *
 * Props:
 *   parcelId  {number}  vineyard_parcels.id
 */
import { useState, useCallback } from 'react';
import { apiJson } from '@terranthro/shared/lib/api.js';
import { border, ink, muted, parchment, TOKENS } from '@terranthro/shared/styles/tokens.js';
import Icon from '@terranthro/shared/components/Icon.jsx';

const REQUEST_TYPE_LABELS = {
  profile:             'Winery Profile',
  vineyard_varietals:  'Varietals Update',
  vineyard_blocks:     'Block Info Update',
  vineyard_claim:      'Vineyard Claim',
  vineyard_new:        'New Vineyard',
  geometry_update:     'Boundary Edit',
};

const STATUS_COLORS = {
  pending:  { bg: TOKENS.warningDim, color: TOKENS.warning },
  approved: { bg: TOKENS.successDim, color: TOKENS.success },
  rejected: { bg: TOKENS.dangerDim, color: TOKENS.danger },
};

function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric',
  });
}

function StatusBadge({ status }) {
  const c = STATUS_COLORS[status] || STATUS_COLORS.pending;
  return (
    <span style={{
      padding: '2px 9px', borderRadius: 10, fontSize: 'var(--type-ui-label-size)', fontWeight: 600,
      background: c.bg, color: c.color, textTransform: 'capitalize',
    }}>
      {status}
    </span>
  );
}

function FieldChange({ entry }) {
  const field = entry.field_name?.replace(/^block\./, '') || '—';
  const isGeometry = field === 'geometry';
  return (
    <div style={{
      display: 'flex', gap: 8, alignItems: 'flex-start',
      padding: '6px 0', borderBottom: `1px solid ${border}18`, fontSize: 'var(--type-body-size)',
    }}>
      <span style={{ minWidth: 100, color: muted, flexShrink: 0, fontWeight: 500 }}>
        {field}
      </span>
      {isGeometry ? (
        <span style={{ color: muted, fontStyle: 'italic' }}>Boundary geometry updated</span>
      ) : (
        <span style={{ color: ink }}>
          {entry.old_value ? (
            <>
              <span style={{ textDecoration: 'line-through', color: muted, marginRight: 6 }}>
                {entry.old_value}
              </span>
              → {entry.new_value || <em style={{ color: muted }}>cleared</em>}
            </>
          ) : (
            entry.new_value || <em style={{ color: muted }}>—</em>
          )}
        </span>
      )}
    </div>
  );
}

export default function ParcelHistorySection({ parcelId }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [log, setLog] = useState([]);
  const [requests, setRequests] = useState([]);

  const load = useCallback(async () => {
    if (loaded) return;
    setLoading(true);
    try {
      const data = await apiJson(`/api/portal/vineyards/${parcelId}/history`);
      setLog(data.log || []);
      setRequests(data.requests || []);
      setLoaded(true);
    } catch {
      // silently fail — history is supplementary
    } finally {
      setLoading(false);
    }
  }, [parcelId, loaded]);

  function handleToggle() {
    if (!open) load();
    setOpen((o) => !o);
  }

  // Group log entries by request_id so they display as a single event
  const groupedLog = [];
  const seen = new Set();
  for (const entry of log) {
    const key = entry.request_id ?? `lone_${entry.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      groupedLog.push({
        key,
        request_id: entry.request_id,
        request_type: entry.request_type,
        edited_at: entry.edited_at,
        reviewed_by: entry.reviewed_by,
        admin_notes: entry.admin_notes,
        entries: log.filter((e) => (e.request_id ?? `lone_${e.id}`) === key),
      });
    }
  }

  // Pending + rejected requests not yet in the log
  const unresolvedRequests = requests.filter((r) => r.status !== 'approved');

  const isEmpty = !loading && loaded && groupedLog.length === 0 && unresolvedRequests.length === 0;

  return (
    <div style={{ marginTop: 16 }}>
      {/* Toggle header */}
      <button
        onClick={handleToggle}
        aria-expanded={open}
        className={`tx-row${open ? ' is-active' : ''}`}
        style={{
          width: '100%', background: 'none', border: 'none', cursor: 'pointer',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          padding: '10px 0', borderTop: `1px solid ${border}`,
        }}
      >
        <span className="tx-title" style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>Edit History</span>
        <span style={{ fontSize: 'var(--type-body-size)', color: muted }}>{open ? <Icon name="chevron-up" /> : <Icon name="chevron-down" />}</span>
      </button>

      {open && (
        <div style={{ paddingBottom: 8 }}>
          {loading && (
            <p style={{ fontSize: 'var(--type-mono-size)', color: muted, padding: '8px 0' }}>Loading…</p>
          )}

          {isEmpty && (
            <p style={{ fontSize: 'var(--type-mono-size)', color: muted, padding: '8px 0' }}>
              No edit history yet.
            </p>
          )}

          {/* Pending / rejected requests */}
          {unresolvedRequests.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              {unresolvedRequests.map((r) => (
                <div key={r.request_id} style={{
                  border: `1px solid ${border}`,
                  borderRadius: 8, padding: '12px 14px', marginBottom: 8,
                  background: parchment,
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>
                      {REQUEST_TYPE_LABELS[r.request_type] || r.request_type}
                    </span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span style={{ fontSize: 'var(--type-ui-label-size)', color: muted }}>{formatDate(r.created_at)}</span>
                      <StatusBadge status={r.status} />
                    </div>
                  </div>
                  {r.admin_notes && (
                    <p style={{ fontSize: 'var(--type-body-size)', color: muted, margin: '4px 0 0', fontStyle: 'italic' }}>
                      Admin note: {r.admin_notes}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Applied changes timeline */}
          {groupedLog.map((group) => (
            <div key={group.key} style={{
              border: `1px solid ${border}`,
              borderRadius: 8, padding: '12px 14px', marginBottom: 8,
              background: parchment,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontSize: 'var(--type-mono-size)', fontWeight: 600, color: ink }}>
                  {REQUEST_TYPE_LABELS[group.request_type] || (group.request_type || 'Data update')}
                </span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {group.reviewed_by && (
                    <span style={{ fontSize: 'var(--type-ui-label-size)', color: muted }}>by {group.reviewed_by}</span>
                  )}
                  <span style={{ fontSize: 'var(--type-ui-label-size)', color: muted }}>{formatDate(group.edited_at)}</span>
                  <StatusBadge status="approved" />
                </div>
              </div>

              {group.entries.map((e, i) => (
                <FieldChange key={i} entry={e} />
              ))}

              {group.admin_notes && (
                <p style={{ fontSize: 'var(--type-body-size)', color: muted, marginTop: 8, fontStyle: 'italic' }}>
                  Note: {group.admin_notes}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
