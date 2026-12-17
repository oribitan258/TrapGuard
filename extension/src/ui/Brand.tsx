// Shared TrapGuard brand + control primitives for the extension pages
// (popup + options). Tailwind v4 logical-property classes only — no inline
// styles (CLAUDE.md). SVG presentation attributes (width/height/stroke) are not
// inline `style` and are allowed. Hebrew/RTL is handled by the host page roots.

/** The TrapGuard red-shield logo (ported verbatim from designs/*.jsx). */
export function ShieldLogo({ size = 32 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 118"
      width={size}
      height={Math.round(size * 1.18)}
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <radialGradient id="tg-fill" cx="50%" cy="34%" r="64%">
          <stop offset="0%" stopColor="#F0455C" />
          <stop offset="48%" stopColor="#B81E30" />
          <stop offset="100%" stopColor="#5A0E18" />
        </radialGradient>
        <filter
          id="tg-border-glow"
          x="-20%"
          y="-15%"
          width="140%"
          height="130%"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur in="SourceGraphic" stdDeviation="2.2" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter
          id="tg-beam-glow"
          x="-30%"
          y="-200%"
          width="160%"
          height="500%"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur in="SourceGraphic" stdDeviation="1.8" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      {/* ① Shield body */}
      <path d="M50 5 L91 18 L91 57 C91 88 71 106 50 115 C29 106 9 88 9 57 L9 18 Z" fill="url(#tg-fill)" />
      {/* ② Glowing outer rim */}
      <path
        d="M50 5 L91 18 L91 57 C91 88 71 106 50 115 C29 106 9 88 9 57 L9 18 Z"
        fill="none"
        stroke="#E0304C"
        strokeWidth="2.5"
        opacity="0.35"
        filter="url(#tg-border-glow)"
      />
      {/* ③ Crisp 1px border */}
      <path
        d="M50 5 L91 18 L91 57 C91 88 71 106 50 115 C29 106 9 88 9 57 L9 18 Z"
        fill="none"
        stroke="#C42438"
        strokeWidth="0.8"
        opacity="0.9"
      />
      {/* ④ Top-edge metallic highlights */}
      <path d="M51 6.5 L89 19" stroke="rgba(255,255,255,0.13)" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M49 6.5 L11 19" stroke="rgba(255,255,255,0.13)" strokeWidth="1.2" strokeLinecap="round" />
      {/* ⑤ Scanner viewport corners — frame the scan area (bold so they read small) */}
      <path d="M30 41 L30 34 L37 34" fill="none" stroke="#FF6B82" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" opacity="0.95" />
      <path d="M70 41 L70 34 L63 34" fill="none" stroke="#FF6B82" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" opacity="0.95" />
      <path d="M30 73 L30 80 L37 80" fill="none" stroke="#FF6B82" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" opacity="0.95" />
      <path d="M70 73 L70 80 L63 80" fill="none" stroke="#FF6B82" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" opacity="0.95" />
      {/* ⑥ Document lines — bold + high-contrast so the "scanned document" reads at 16-22px */}
      <rect x="37" y="41.5" width="26" height="5" rx="2.5" fill="#FFFFFF" opacity="0.92" />
      <rect x="41" y="69.5" width="18" height="5" rx="2.5" fill="#FFFFFF" opacity="0.5" />
      {/* ⑦ Scan beam — wide glow halo */}
      <rect x="23" y="52" width="54" height="8" rx="4" fill="#FF3355" opacity="0.55" filter="url(#tg-beam-glow)" />
      {/* ⑧ Scan beam — crisp bright bar (the unmistakable scanner) */}
      <rect x="23" y="53.8" width="54" height="4.4" rx="2.2" fill="#FFFFFF" />
      {/* ⑨ Scanner origin dot — bright, on the beam */}
      <circle cx="23" cy="56" r="4.2" fill="#FF6B82" />
    </svg>
  );
}

/** Emerald check-shield used to mark the "100% local" privacy guarantee. */
export function PrivacyShield({ size = 20 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className="shrink-0 text-emerald-ink"
    >
      <path
        d="M12 2.5 L20 5 V11 C20 16 16.5 19.5 12 21.5 C7.5 19.5 4 16 4 11 V5 Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M8.5 11.8 L11 14.2 L15.5 9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The "TrapGuard" wordmark — a TWO-TONE logotype that pairs with the ruby shield:
 * "Trap" in steel-white (`text-text-primary`, so it auto-adapts in the light
 * theme) and "Guard" in the ruby gradient (class `.tg-wordmark`, see tailwind.css)
 * that echoes the shield. A soft crimson glow keeps the cyber edge. Latin/LTR
 * (brand name, never translated). `className` = size.
 */
export function Wordmark({ className = 'text-base' }: { className?: string }) {
  return (
    <span
      dir="ltr"
      className={`inline-flex font-extrabold tracking-tight text-text-primary [unicode-bidi:isolate] drop-shadow-[0_0_10px_rgba(224,48,76,0.45)] ${className}`}
    >
      Trap
      <span className="tg-wordmark bg-clip-text text-transparent [-webkit-background-clip:text] [-webkit-text-fill-color:transparent]">
        Guard
      </span>
    </span>
  );
}

/** TrapGuard wordmark + shield, used in page headers. */
export function Logotype({ size = 28 }: { size?: number }) {
  return (
    <div className="flex flex-row items-center gap-2.5">
      <ShieldLogo size={size} />
      <Wordmark className="text-lg" />
    </div>
  );
}

/** A 36×20 pill toggle. Controlled; logical `start-*` so it slides correctly under RTL. */
export function Toggle({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onChange}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 ${
        on ? 'bg-emerald' : 'bg-border'
      }`}
    >
      <span
        className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all duration-200 ${
          on ? 'start-[18px]' : 'start-0.5'
        }`}
      />
    </button>
  );
}
