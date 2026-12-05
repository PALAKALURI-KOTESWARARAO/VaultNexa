import { useParams, Link } from 'react-router-dom';
import { DocumentPreview } from '../components/DocumentPreview';
import { useState } from 'react';

export function SharedTokenPage() {
  const { token } = useParams<{ token: string }>();
  const [accessError, setAccessError] = useState<string | null>(null);

  if (!token) {
    return (
      <div className="container">
        <div className="alert alert-error">Missing share token.</div>
      </div>
    );
  }

  return (
    <div className="container stack-md">
      <div className="breadcrumb">
        <Link to="/">&larr; Back to My Documents</Link>
      </div>

      <section className="card stack-md">
        <div className="card-header">
          <div>
            <h2>Direct Share Link Access</h2>
            <p className="muted small">
              Validated live against your authenticated account and current share status.
            </p>
          </div>
          {!accessError && (
            <a
              href={`/api/documents/shared-token/${encodeURIComponent(token)}/download`}
              className="btn btn-primary btn-sm"
            >
              Attempt Download
            </a>
          )}
        </div>

        <DocumentPreview
          viewUrl={`/api/documents/shared-token/${encodeURIComponent(token)}/view`}
          mimeType="auto"
          title="Shared document"
          onAccessError={(_status, msg) => setAccessError(msg)}
        />
      </section>
    </div>
  );
}
