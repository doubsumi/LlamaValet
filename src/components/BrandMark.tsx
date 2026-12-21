import logoUrl from "../assets/logo.png";

/**
 * LlamaValet brand mark: a black tile holding a white suit-collar V (two wide
 * lapels with two-tier notched outer edges and a steep, smooth inner V) and a
 * round alpaca brooch pinned on the outer curve of the right lapel.
 * Pure black and white; mirrors docs/assets/logo.png.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <img
      src={logoUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={`shrink-0 select-none rounded-[22%] object-cover ${className ?? ""}`}
    />
  );
}
