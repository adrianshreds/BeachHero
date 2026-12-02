import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <h1>Not found</h1>
      <p className="muted">
        This photo or clip isn&apos;t available. <Link href="/">Find media by beach and date</Link>.
      </p>
    </>
  );
}
