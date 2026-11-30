import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, Loader2, ShieldAlert } from 'lucide-react';
import { Button } from './ui/Button';
import { usePageMeta } from '../hooks/usePageMeta';

interface Verified {
  name: string;
  courseTitle: string;
  issuedAt: string | null;
  certificateId: string;
}

type State = { status: 'loading' } | { status: 'valid'; cert: Verified } | { status: 'invalid' } | { status: 'error' };

/**
 * Public page anyone can open to check a certificate. It shows only the holder's name, the course, the issue date
 * and the certificate id (what the server's verification endpoint returns).
 */
export const VerifyCertificate = () => {
  const { certificateId } = useParams<{ certificateId: string }>();
  const [state, setState] = useState<State>({ status: 'loading' });

  usePageMeta({
    title: 'Verify a certificate | MyLearningLaunchpad',
    description: 'Check that a MyLearningLaunchpad certificate is genuine.',
    path: `/verify/${certificateId ?? ''}`,
    noindex: true,
  });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    fetch(`/api/verify-certificate?id=${encodeURIComponent(certificateId ?? '')}`)
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 404 || res.status === 400) return setState({ status: 'invalid' });
        if (!res.ok) return setState({ status: 'error' });
        const data = await res.json();
        setState(data.valid ? { status: 'valid', cert: data } : { status: 'invalid' });
      })
      .catch(() => !cancelled && setState({ status: 'error' }));
    return () => {
      cancelled = true;
    };
  }, [certificateId]);

  const issued =
    state.status === 'valid' && state.cert.issuedAt
      ? new Date(state.cert.issuedAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
      : null;

  return (
    <main id="main" className="min-h-screen bg-slate-50 px-6 pb-20 pt-32">
      <div className="mx-auto max-w-xl rounded-3xl border border-slate-100 bg-white p-8 text-center shadow-xl sm:p-10" data-testid="verify-card">
        {state.status === 'loading' && (
          <p className="flex items-center justify-center gap-2 text-slate-700" role="status">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Checking this certificate…
          </p>
        )}

        {state.status === 'valid' && (
          <>
            <CheckCircle2 className="mx-auto h-14 w-14 text-green-700" aria-hidden="true" />
            <h1 className="mt-4 text-2xl font-bold text-slate-900">Verified certificate</h1>
            <p className="mt-2 text-slate-700">This certificate was issued by MyLearningLaunchpad AI Leadership Academy.</p>
            <dl className="mt-6 space-y-4 rounded-2xl bg-slate-50 p-5 text-left">
              <div>
                <dt className="text-xs font-bold uppercase tracking-widest text-slate-600">Awarded to</dt>
                <dd className="text-lg font-bold text-slate-900">{state.cert.name}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold uppercase tracking-widest text-slate-600">Course</dt>
                <dd className="font-semibold text-slate-900">{state.cert.courseTitle}</dd>
              </div>
              {issued && (
                <div>
                  <dt className="text-xs font-bold uppercase tracking-widest text-slate-600">Issued on</dt>
                  <dd className="font-semibold text-slate-900">{issued}</dd>
                </div>
              )}
              <div>
                <dt className="text-xs font-bold uppercase tracking-widest text-slate-600">Certificate ID</dt>
                <dd className="break-all font-mono text-xs font-bold text-slate-900">{state.cert.certificateId}</dd>
              </div>
            </dl>
          </>
        )}

        {state.status === 'invalid' && (
          <>
            <ShieldAlert className="mx-auto h-14 w-14 text-red-700" aria-hidden="true" />
            <h1 className="mt-4 text-2xl font-bold text-slate-900">We couldn't verify this certificate</h1>
            <p className="mt-2 text-slate-700">No certificate matches this ID. Check the link or ID and try again.</p>
          </>
        )}

        {state.status === 'error' && (
          <>
            <ShieldAlert className="mx-auto h-14 w-14 text-amber-700" aria-hidden="true" />
            <h1 className="mt-4 text-2xl font-bold text-slate-900">Verification is unavailable right now</h1>
            <p className="mt-2 text-slate-700">Please try again in a few minutes.</p>
          </>
        )}

        <Link to="/" className="mt-8 inline-block">
          <Button variant="outline" className="rounded-full px-8">Back to MyLearningLaunchpad</Button>
        </Link>
      </div>
    </main>
  );
};
