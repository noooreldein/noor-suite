/** Notification bell + dropdown feed for the topbar. */
import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../store/AppStore';
import * as backend from '../../lib/backend';

export function NotificationCenter() {
  const { data, update } = useStore();
  const [open, setOpen] = useState(false);
  const unread = data.notifications.filter(n => !n.read);

  // The feed is capped at the newest 200, so the badge counts what the database
  // says is unread rather than what this window happens to contain.
  const [remoteUnread, setRemoteUnread] = useState<number | null>(null);
  const refreshCount = useCallback(() => {
    if (backend.getMode() !== 'cloud') { setRemoteUnread(null); return; }
    backend.notificationsUnreadRemote().then(n => setRemoteUnread(n)).catch(() => {});
  }, []);
  useEffect(() => { refreshCount(); }, [refreshCount, data.notifications]);
  const unreadCount = remoteUnread ?? unread.length;

  return (
    <div style={{ position: 'relative' }}>
      {/* The bell was an emoji, so the button is a word now: a button whose only content is
          a picture is the first thing to break when the picture does not arrive. */}
      <button className="btn btn-outline" onClick={() => setOpen(o => !o)} style={{ padding: '7px 11px', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 'var(--t-xs)' }}>التنبيهات</span>
        {unreadCount > 0 && <span style={{ background: 'var(--bad)', color: 'var(--primary-ink)', borderRadius: 'var(--r-pill)', fontSize: 'var(--t-xs)', padding: '1px 6px', fontWeight: 700 }}>{unreadCount}</span>}
      </button>
      {open && (
        <div className="card" style={{ position: 'absolute', top: 42, insetInlineEnd: 0, width: 290, zIndex: 100 }}>
          <div className="card-head"><h3>التنبيهات</h3>
            <button className="chip" onClick={() => { data.notifications.forEach(n => !n.read && update('notifications', n.id, { read: true })); setTimeout(refreshCount, 800); }}>تعليم الكل كمقروء</button>
          </div>
          <div style={{ maxHeight: 280, overflowY: 'auto' }}>
            {data.notifications.map(n => (
              <div key={n.id} style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)', background: n.read ? 'transparent' : 'var(--primary-soft)' }}>
                <b style={{ fontSize: 'var(--t-xs)' }}>{n.title}</b>
                <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>{n.body}</div>
              </div>
            ))}
            {!data.notifications.length && <div className="empty">لا تنبيهات</div>}
          </div>
        </div>
      )}
    </div>
  );
}
