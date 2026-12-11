import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Leaf, LoaderCircle, ShieldAlert } from 'lucide-react';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

type CropHealthExample = {
  farmer_id: string;
  farmer_name: string;
  crop: 'Rice' | 'Maize' | string;
  status: string;
  condition: string;
  confidence: number;
  reference_label: string;
  prediction_correct: boolean;
  image_name: string;
};

type CropHealthResults = {
  metrics: {
    images: number;
    classes: number;
    train_images: number;
    test_images: number;
    health_status: {
      accuracy: number;
      precision_affected: number;
      recall_affected: number;
      f1_affected: number;
    };
    condition_classifier: { accuracy: number; macro_f1: number };
    evaluation: string;
    source: string;
  };
  examples: CropHealthExample[];
};

function pct(value: number) {
  return `${(value * 100).toFixed(1)}%`;
}

export function CropHealthDemoPanel() {
  const [results, setResults] = useState<CropHealthResults | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE_URL}/cv-health/demo`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.detail || `Could not load CV examples (${response.status}).`);
        return body as CropHealthResults;
      })
      .then((body) => { if (!cancelled) setResults(body); })
      .catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : 'Could not load CV examples.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  return (
    <main className="flex-1 overflow-y-auto bg-app-canvas px-6 py-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-app-safe">Computer vision showcase</p>
            <h2 className="mt-2 font-heading text-[28px] font-semibold tracking-tight text-app-ink">Rice & maize crop health</h2>
            <p className="mt-1.5 max-w-3xl text-sm text-app-muted">Image classifier output for separate synthetic demo farmer profiles. It predicts healthy versus disease or pest symptoms, then names the closest label from the training classes.</p>
          </div>
          <div className="rounded-full border border-app-review/30 bg-app-review-soft px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-app-review">Illustrative CV demo</div>
        </div>

        {loading && <div className="flex items-center gap-2 rounded-xl border border-app-line bg-app-panel p-4 text-xs text-app-muted"><LoaderCircle size={15} className="animate-spin" />Loading crop-health results…</div>}

        {error && !loading && (
          <div role="alert" className="flex items-start gap-3 rounded-xl border border-app-review/30 bg-app-panel p-4 text-xs leading-5 text-app-muted">
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-app-review" />
            <div><strong className="text-app-ink">CV showcase isn’t prepared yet.</strong><p className="mt-1">{error}</p><p className="mt-2">Run <code className="rounded bg-app-panel-soft px-1.5 py-0.5">python scripts/train_crop_health_demo.py</code> after placing the ICAR archive at <code className="rounded bg-app-panel-soft px-1.5 py-0.5">Downloads\Rice_and_Maize_Dataset.zip</code>.</p></div>
          </div>
        )}

        {results && (
          <>
            <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="Labeled images" value={results.metrics.images.toLocaleString()} />
              <Metric label="Held-out health accuracy" value={pct(results.metrics.health_status.accuracy)} />
              <Metric label="Affected-class F1" value={pct(results.metrics.health_status.f1_affected)} />
              <Metric label="Condition classes" value={`${results.metrics.classes}`} />
            </section>

            <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {results.examples.map((example) => (
                <article key={example.farmer_id} className="overflow-hidden rounded-2xl border border-app-line bg-app-panel shadow-sm">
                  <div className="aspect-[16/10] bg-app-panel-soft">
                    <img src={`${API_BASE_URL}/cv-health/demo/images/${encodeURIComponent(example.image_name)}`} alt={`${example.crop} crop sample classified as ${example.condition}`} className="h-full w-full object-cover" loading="lazy" />
                  </div>
                  <div className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div><p className="font-mono text-[10px] text-app-muted">{example.farmer_id}</p><h3 className="mt-0.5 text-sm font-semibold text-app-ink">{example.farmer_name}</h3></div>
                      <span className="rounded-full bg-app-panel-soft px-2.5 py-1 text-[10px] font-semibold text-app-muted">{example.crop}</span>
                    </div>
                    <div className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold ${example.status === 'Healthy' ? 'bg-app-safe-soft text-app-safe' : 'bg-app-investigate-soft text-app-investigate'}`}>
                      {example.status === 'Healthy' ? <CheckCircle2 size={14} /> : <ShieldAlert size={14} />}
                      <span>{example.status}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="text-app-muted">Predicted condition</span>
                      <span className="text-right font-medium text-app-ink">{example.condition}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3 border-t border-app-line pt-2 text-[10px]">
                      <span className="text-app-muted">Model confidence</span><span className="font-mono font-semibold text-app-ink">{pct(example.confidence)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3 text-[10px]">
                      <span className="text-app-muted">Dataset reference label</span>
                      <span className={`text-right font-semibold ${example.prediction_correct ? 'text-app-safe' : 'text-app-review'}`}>{example.reference_label}{example.prediction_correct ? ' · matched' : ' · differs'}</span>
                    </div>
                  </div>
                </article>
              ))}
            </section>

            <div className="space-y-1 rounded-xl border border-app-line bg-app-panel px-4 py-3 text-[10px] leading-4 text-app-muted">
              <p><Leaf size={12} className="mr-1 inline text-app-safe" />{results.metrics.source}</p>
              <p>{results.metrics.evaluation} The demo farmer IDs are synthetic. The image-level holdout is a showcase evaluation, not proof of field or claim-level accuracy. This classifier identifies dataset crop-health categories; it does not determine insurance fraud or estimate claim damage.</p>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl border border-app-line bg-app-panel p-4"><p className="text-[10px] font-semibold uppercase tracking-wider text-app-muted">{label}</p><p className="mt-1 font-mono text-xl font-bold text-app-ink">{value}</p></div>;
}
