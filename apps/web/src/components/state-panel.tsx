import type { ReactNode } from "react";

export type StatePanelVariant = "loading" | "empty" | "error";

type StatePanelProps = {
  variant: StatePanelVariant;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** Title element; defaults to a paragraph. Use "h1" only when the panel is the page's sole content. */
  titleAs?: "p" | "h1";
};

/**
 * Shared loading / empty / error panel.
 * - loading: polite status with a skeleton, marked busy
 * - empty: polite status, dashed border
 * - error: assertive alert
 */
export function StatePanel({
  variant,
  title,
  description,
  action,
  titleAs: Title = "p",
}: StatePanelProps) {
  const tone =
    variant === "error"
      ? "border-red-300 bg-red-50"
      : variant === "empty"
        ? "border-dashed border-zinc-300 bg-white"
        : "border-zinc-200 bg-white";

  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      aria-busy={variant === "loading" ? true : undefined}
      className={`border px-5 py-10 text-center ${tone}`}
    >
      {variant === "loading" ? (
        <div aria-hidden className="mx-auto mb-4 max-w-xs space-y-2">
          <div className="h-3 animate-pulse rounded bg-zinc-200" />
          <div className="mx-auto h-3 w-2/3 animate-pulse rounded bg-zinc-200" />
        </div>
      ) : null}
      <Title
        className={`text-base font-medium ${
          variant === "error" ? "text-red-900" : "text-zinc-900"
        }`}
      >
        {title}
      </Title>
      {description ? (
        <p
          className={`mx-auto mt-2 max-w-md text-sm leading-6 ${
            variant === "error" ? "text-red-800" : "text-zinc-500"
          }`}
        >
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-5 flex justify-center">{action}</div> : null}
    </div>
  );
}
