import Image from "next/image";

type BrandMarkProps = {
  size?: number;
  className?: string;
  priority?: boolean;
};

/** Official BeachHero B mark — do not replace with invented artwork. */
export function BrandMark({
  size = 32,
  className,
  priority = false,
}: BrandMarkProps) {
  return (
    <Image
      src="/brand/beachhero-b.png"
      alt=""
      width={size}
      height={Math.round((size * 135) / 158)}
      className={["h-auto w-auto", className].filter(Boolean).join(" ")}
      style={{ width: size, height: "auto" }}
      priority={priority}
    />
  );
}
