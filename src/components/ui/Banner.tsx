import { FlaskConical } from 'lucide-react';

/** App-level notice clarifying that all data currently shown is presentation fixture data. */
export function PreviewBanner() {
  return (
    <div className="zw-preview-banner" role="note" data-testid="preview-banner">
      <FlaskConical aria-hidden="true" />
      <span>
        <strong>UI prototype · preview data.</strong> Every metric, chart and experiment shown is a deterministic
        presentation fixture — no simulation, training or backend is attached. Interactive preview runs are clearly
        labelled and do not produce real results.
      </span>
    </div>
  );
}
