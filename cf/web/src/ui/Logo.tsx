/** Hydra işareti: gövde ve üç baş. Rengi bulunduğu yerin `color`ı belirler. */
export const Logo = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="currentColor" aria-hidden="true" focusable="false">
    <g fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 27 V22 C16 17 7 18 7 12.4" />
      <path d="M16 27 V22 C16 17 25 18 25 12.4" />
      <path d="M16 22 V9.8" />
    </g>
    <path
      fillRule="evenodd"
      d="M3.7 9.2 a3.3 3.3 0 1 0 6.6 0 a3.3 3.3 0 1 0 -6.6 0 Z M4.9 8.6 a.9 .9 0 1 0 1.8 0 a.9 .9 0 1 0 -1.8 0 Z M21.7 9.2 a3.3 3.3 0 1 0 6.6 0 a3.3 3.3 0 1 0 -6.6 0 Z M23.3 8.6 a.9 .9 0 1 0 1.8 0 a.9 .9 0 1 0 -1.8 0 Z M12.7 6.2 a3.3 3.3 0 1 0 6.6 0 a3.3 3.3 0 1 0 -6.6 0 Z M14.1 5.6 a.9 .9 0 1 0 1.8 0 a.9 .9 0 1 0 -1.8 0 Z"
    />
  </svg>
);
