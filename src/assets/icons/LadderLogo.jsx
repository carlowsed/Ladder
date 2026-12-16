export default function LadderLogo({ size = 32, className = "", title = "Ladder" }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      role="img"
      aria-label={title}
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect x="1" y="1" width="38" height="38" rx="11" fill="var(--ladder-logo-mark, #111)" />
      <path
        d="M13 10.5V29.5M27 10.5V29.5M13.5 25.5H26.5M13.5 19.5H24.5M13.5 13.5H22.5"
        stroke="var(--ladder-logo-contrast, #fff)"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
