import { useId, type SVGProps } from "react";

/** The Cut app mark: an editing frame and a splice wedge, as in the desktop app icon. */
export function HyperframesMark({ viewBox = "0 0 100 100", ...props }: SVGProps<SVGSVGElement>) {
  const wedgeGradient = useId();
  return (
    <svg
      viewBox={viewBox}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      {...props}
    >
      <g transform="translate(50 50) scale(0.15) translate(-516 -512)">
        <path
          d="M320 326H510L424 512L510 698H320C294 698 274 678 274 652V372C274 346 294 326 320 326Z"
          fill="var(--color-text-0, #F3F1EC)"
        />
        <path d="M556 326L758 512L556 698L484 512Z" fill={`url(#${wedgeGradient})`} />
      </g>
      <defs>
        <linearGradient
          id={wedgeGradient}
          x1="490"
          y1="310"
          x2="730"
          y2="710"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#5CF2BF" />
          <stop offset="1" stopColor="#1FC992" />
        </linearGradient>
      </defs>
    </svg>
  );
}
