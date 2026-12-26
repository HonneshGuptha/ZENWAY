import type { ImgHTMLAttributes } from "react"

export type MascotPose = "idle" | "standing" | "riding" | "stand" | "loader" | "home" | "rent" | "ride" | "carry" | "activity" | "walkthrough" | "notfound" | "error" | "payment" | "intro" | "helmet-on" | "mount" | "notify" | "kick"

export interface ZenwayMascotProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "width" | "height"> {
  pose?: MascotPose
  size?: "sm" | "md" | "lg" | "xl" | number
}

const sizeMap = { sm: 64, md: 110, lg: 160, xl: 220 } as const

/** Owner-approved ZENWAY Mascot Kit v2; static SVG artwork, no prototype scripts. */
export function ZenwayMascot({ pose = "idle", size = "md", className = "", alt = "", ...props }: ZenwayMascotProps) {
  const asset = pose === "idle" || pose === "standing" ? "stand" : pose === "riding" ? "loader" : pose
  const width = typeof size === "number" ? size : sizeMap[size]
  return <img {...props} src={`/assets/mascot/zen-${asset}.svg`} alt={alt} width={width} className={`h-auto object-contain ${className}`} draggable={false} />
}
