/** An empty list says what is not there and what would put something there.
 *
 *  «لا توجد بيانات» is the same sentence on every screen, which makes it say nothing: the
 *  person cannot tell whether they are looking at a filter that matched nothing, a company
 *  with no records yet, or a read that failed. So the caller passes a sentence about its own
 *  list, and the action that creates the first row when there is one. */
export function EmptyState({ title, msg, action }: {
  title?: string;
  msg?: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="empty-state">
      {title && <div className="empty-title">{title}</div>}
      <div className="empty-msg">{msg ?? 'مفيش صفوف هنا لسه.'}</div>
      {action && <button className="btn btn-outline btn-sm" onClick={action.onClick}>{action.label}</button>}
    </div>
  );
}
