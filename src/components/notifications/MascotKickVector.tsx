import { ZenwayMascot } from "@/components/ui/ZenwayMascot"

export interface MascotKickVectorProps {
  pose?: "hover" | "kick" | "idle" | "windup"
  size?: number
  className?: string
}

/** Only the approved mascot artwork, never the kit's sample notification card. */
export function MascotKickVector({ pose = "hover", size = 56, className = "" }: MascotKickVectorProps) {
  return <ZenwayMascot pose={pose === "kick" || pose === "windup" ? "kick" : "notify"} size={size} className={className} />
}
