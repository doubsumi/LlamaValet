import { useId } from "react";

/**
 * LlamaValet brand mark: a black squircle holding a white shirt-collar V (two
 * soft-curved lapels with sharp tips) and a small alpaca cameo brooch pinned on
 * its lower-right lapel. Pure black and white.
 * Single source of truth for the in-app symbol (docs/assets/logo.svg mirrors it).
 */
export function BrandMark({ className }: { className?: string }) {
  const clipId = `lv-pin-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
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
        <clipPath id={clipId}>
          <circle cx="0" cy="0" r="58" />
        </clipPath>
      </defs>
      <rect width="512" height="512" rx="116" fill="#000000" />
      <path
        d="M84 112C118 146 154 170 192 180C192 186 194 198 196 214C196 320 222 400 256 452C192 364 128 232 84 112Z"
        fill="#FFFFFF"
      />
      <path
        d="M428 112C394 146 358 170 322 180C322 186 320 198 318 214C318 320 292 400 256 452C320 364 384 232 428 112Z"
        fill="#FFFFFF"
      />
      <g transform="translate(320 332)">
        <circle r="66" fill="#000000" stroke="#FFFFFF" strokeWidth="8" />
        <g clipPath={`url(#${clipId})`}>
          <g transform="scale(0.9) translate(0 2)">
            <path
              d="M-36 64C-36 34-28 6-12-22C-18-34-16-46-10-58C-2-46 0-32 0-22C4-34 8-46 14-56C20-42 18-28 12-20C24-22 34-18 42-8C50 0 54 10 50 18C46 26 36 28 28 24C22 26 20 30 22 38C24 46 22 56 20 64Z"
              fill="#FFFFFF"
            />
            <path
              d="M27 4C31 9 37 9 41 3"
              stroke="#000000"
              strokeWidth="4.6"
              strokeLinecap="round"
            />
            <path
              d="M42 16C45 20 49 19 52 14"
              stroke="#000000"
              strokeWidth="4"
              strokeLinecap="round"
            />
          </g>
        </g>
      </g>
    </svg>
  );
}
