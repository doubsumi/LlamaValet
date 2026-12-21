import { useId } from "react";

/**
 * LlamaValet brand mark: an ivory bow tie with a gold knot on an ink squircle.
 * Single source of truth for the in-app symbol (docs/assets/logo.svg mirrors it).
 */
export function BrandMark({ className }: { className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const bgId = `lv-bg-${uid}`;
  const wingId = `lv-wing-${uid}`;
  const goldId = `lv-gold-${uid}`;
  return (
    <svg
      viewBox="0 0 512 512"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={bgId} x1="60" y1="32" x2="452" y2="480" gradientUnits="userSpaceOnUse">
          <stop stopColor="#162A45" />
          <stop offset="1" stopColor="#091220" />
        </linearGradient>
        <linearGradient id={wingId} x1="100" y1="150" x2="420" y2="370" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FCF9F2" />
          <stop offset="1" stopColor="#E8DDC9" />
        </linearGradient>
        <linearGradient id={goldId} x1="222" y1="196" x2="292" y2="316" gradientUnits="userSpaceOnUse">
          <stop stopColor="#E4C88D" />
          <stop offset="1" stopColor="#AC874F" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#${bgId})`} />
      <rect
        x="5"
        y="5"
        width="502"
        height="502"
        rx="112"
        stroke="#E4C88D"
        strokeOpacity="0.18"
        strokeWidth="3"
      />
      <path
        d="M230 226C190 196 142 170 86 150C100 206 106 294 94 366C146 350 194 320 230 288V226Z"
        fill={`url(#${wingId})`}
      />
      <path
        d="M282 226C322 196 370 170 426 150C412 206 406 294 418 366C366 350 318 320 282 288V226Z"
        fill={`url(#${wingId})`}
      />
      <path
        d="M256 196L289 228L287 284L256 316L225 284L223 228L256 196Z"
        fill={`url(#${goldId})`}
      />
      <path
        d="M256 214L274 232L273 280L256 298L238 280L237 232L256 214Z"
        fill="#0B1524"
        fillOpacity="0.20"
      />
      <path d="M256 196L289 228L287 284L256 316V196Z" fill="#FFFFFF" fillOpacity="0.08" />
    </svg>
  );
}
