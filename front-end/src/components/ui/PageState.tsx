/* Page-level loading and failure states (A1). A module that is still loading shows the shape of a page (heading and rows) instead of an
   empty panel; a module that failed to load says so and offers Retry. */
import { Icon } from "./Icon";

/** The shape of a page while it loads. A busy live region with a hidden label. `register` (the default): a heading, a strip of tiles and
 *  table rows. `record` (C2): a heading, the record's main column and its details column. */
export function PageSkeleton({ label = "Loading this page", kind = "register" }: { label?: string; kind?: "register" | "record" }) {
  return (
    <div className="page page-skeleton" aria-busy="true" aria-live="polite">
      <span className="vh">{label}</span>
      <div className="skel sk-title" />
      <div className="skel sk-sub" />
      {kind === "record" ? (
        <div className="rec-grid">
          <div className="card sk-card">{[0, 1, 2, 3].map((i) => <div key={i} className="skel sk-row" />)}</div>
          <div className="rec-side"><div className="card sk-card">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="skel sk-line" />)}</div></div>
        </div>
      ) : (
        <>
          <div className="sk-tiles">{[0, 1, 2, 3].map((i) => <div key={i} className="skel sk-tile" />)}</div>
          <div className="card sk-card">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="skel sk-row" />)}</div>
        </>
      )}
    </div>
  );
}

/** Shown when a page could not be loaded or crashed while drawing. `slow` is the softer message while a load is taking long. */
export function PageLoadError({ onRetry, slow = false }: { onRetry: () => void; slow?: boolean }) {
  return (
    <div className="page">
      <div className="empty page-error" role={slow ? "status" : "alert"}>
        <div className="ei"><Icon name={slow ? "clock" : "alert"} /></div>
        <h4>{slow ? "This page is taking longer than usual" : "This page didn’t load"}</h4>
        <p>{slow ? "Your connection may be slow. You can keep waiting or try again." : "Check your connection and try again."}</p>
        <button type="button" className="btn btn-primary" onClick={onRetry}><Icon name="refresh" />Retry</button>
      </div>
    </div>
  );
}
