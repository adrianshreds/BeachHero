import Link from "next/link";

export default function NotFound() {
  return (
    <section className="panel account-sheet" aria-labelledby="missing-heading">
      <div className="workspace-heading">
        <h1 id="missing-heading">Capture unavailable</h1>
        <p className="muted">This photo or clip isn&apos;t available. Try another beach or date.</p>
      </div>
      <Link className="button" href="/gallery">Find footage</Link>
    </section>
  );
}
