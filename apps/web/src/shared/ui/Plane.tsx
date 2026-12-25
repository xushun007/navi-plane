export function Plane() {
  return (
    <svg viewBox="0 0 100 84" fill="none" aria-hidden="true">
      <path fill="#709eff" d="M3 33 96 3 36 48Z" />
      <path fill="#204abf" d="m36 48 60-45-53 73Z" />
      <path fill="#91bcff" d="m43 76 5-24L96 3Z" />
      <path fill="#336dff" d="M48 52 96 3 78 81Z" />
      <path fill="#d8ebff" d="M30 45 96 3 36 48Z" />
    </svg>
  );
}
export function Hero() {
  return (
    <div className="hero">
      <svg aria-hidden="true" viewBox="0 0 340 115">
        <path
          d="M18 83C48 101 106 99 104 73C102 52 71 66 88 84S137 84 156 62"
          stroke="#88adfa"
          fill="none"
          strokeWidth="1.5"
          strokeDasharray="4 5"
          strokeLinecap="round"
        />
        <g fill="#e9f1ff">
          <path d="M210 82a10 10 0 0 1 11-10 16 16 0 0 1 31 1 9 9 0 0 1 11 9Z" />
          <path d="M76 36a6 6 0 0 1 7-6 10 10 0 0 1 19 0 6 6 0 0 1 7 6Z" />
        </g>
        <path
          fill="#7ea6ff"
          d="m244 21 2 6 6 2-6 2-2 6-2-6-6-2 6-2ZM130 10l1.5 4.5L136 16l-4.5 1.5L130 22l-1.5-4.5L124 16l4.5-1.5Z"
        />
        <circle cx="280" cy="55" r="2" fill="#bad5ff" />
        <circle cx="58" cy="56" r="2" fill="#bad5ff" />
      </svg>
      <Plane />
    </div>
  );
}
