import { YoutubeSolid } from "iconoir-react";

export default function PlatformIcon({ platform, className = "", decorative = false, monochrome = false }) {
  const label = { kick: "Kick", twitch: "Twitch", youtube: "YouTube" }[platform] || platform;
  return (
    <span
      className={`mv-platform-logo ${platform} ${monochrome ? "is-monochrome" : ""} ${className}`}
      title={label}
      aria-hidden={decorative || undefined}
    >
      {platform === "youtube" ? (
        <YoutubeSolid
          width="20"
          height="20"
          role={decorative ? undefined : "img"}
          aria-hidden={decorative || undefined}
          aria-label={decorative ? undefined : label}
          data-icon="youtube-solid"
          data-icon-source="iconoir"
        />
      ) : (
        <svg
          viewBox={platform === "twitch" ? "0 0 2400 2800" : "0 0 24 24"}
          width="20"
          height="20"
          role={decorative ? undefined : "img"}
          aria-label={decorative ? undefined : label}
        >
          {platform === "kick" ? (
            <path
              fill="currentColor"
              d="M0 .028h7.7v5.32h2.561v-2.66h2.562V.028h7.7v7.996H17.96v2.66h-2.562v2.66h2.562v2.66h2.562V24h-7.699v-2.66h-2.562v-2.66H7.7V24H0V.028Z"
              transform="translate(1.75 0)"
            />
          ) : (
            <>
              <path
                fill="currentColor"
                d="M500 0 0 500v1800h600v500l500-500h400l900-900V0H500Zm1700 1300-400 400h-400l-350 350v-350H600V200h1600v1100Z"
              />
              <path fill="currentColor" d="M1700 550h200v600h-200ZM1150 550h200v600h-200Z" />
            </>
          )}
        </svg>
      )}
    </span>
  );
}
