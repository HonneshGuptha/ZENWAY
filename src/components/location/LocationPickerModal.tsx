import * as React from "react"
import { CampusMap } from "./CampusMap"
import { CAMPUS_LANDMARKS, RTC_CAMPUS_LOCATION, type CampusLocation } from "@/constants/campus"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { MapPin, Search, Check, Compass, LocateFixed } from "lucide-react"

function resolveDefaultLocation(name: string): CampusLocation | null {
  if (!name.trim()) return RTC_CAMPUS_LOCATION
  const normalized = name.trim().toLowerCase()
  if (["ruas peenya campus", "peenya campus block", "rtc campus"].includes(normalized)) return RTC_CAMPUS_LOCATION
  const match = CAMPUS_LANDMARKS.find(l => l.name.toLowerCase() === normalized)
  if (match) return match
  const pin = name.match(/^Pin: (-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)$/)
  if (pin && Math.abs(Number(pin[1])) <= 90 && Math.abs(Number(pin[2])) <= 180) {
    return { name, lat: Number(pin[1]), lng: Number(pin[2]), category: "general" }
  }
  // Unknown text must never silently inherit a different location's coordinates.
  return null
}

interface LocationPickerModalProps {
  isOpen: boolean
  onClose: () => void
  onSelect: (loc: CampusLocation) => void
  title?: string
  initialLocationName?: string
}

export function LocationPickerModal(props: LocationPickerModalProps) {
  return props.isOpen ? <OpenLocationPicker key={props.initialLocationName} {...props} /> : null
}

function OpenLocationPicker({
  isOpen,
  onClose,
  onSelect,
  title = "Select Campus Location",
  initialLocationName = "",
}: LocationPickerModalProps) {
  const [search, setSearch] = React.useState("")
  const currentKey = `${isOpen}:${initialLocationName}`
  const [syncedState, setSyncedState] = React.useState<{ key: string; location: CampusLocation | null }>(() => ({
    key: currentKey,
    location: resolveDefaultLocation(initialLocationName),
  }))

  if (syncedState.key !== currentKey) {
    setSyncedState({
      key: currentKey,
      location: resolveDefaultLocation(initialLocationName),
    })
  }

  const selected = syncedState.location
  const requestId = React.useRef(0)
  const [locating, setLocating] = React.useState(false)
  const [locationError, setLocationError] = React.useState("")
  React.useEffect(() => {
    return () => { requestId.current++ }
  }, [currentKey])
  const setSelected = React.useCallback((loc: CampusLocation) => {
    requestId.current++
    setLocating(false)
    setLocationError("")
    setSyncedState({ key: currentKey, location: loc })
  }, [currentKey])
  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      setLocationError("Location is unavailable. Choose a landmark or drop a pin.")
      return
    }
    const id = ++requestId.current
    setLocating(true)
    setLocationError("")
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (requestId.current !== id) return
      setSelected({
        name: `Pin: ${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)}`,
        lat: coords.latitude, lng: coords.longitude, category: "general",
      })
    }, () => {
      if (requestId.current !== id) return
      setLocating(false)
      setLocationError("Could not access your location. Select a landmark or drop a pin instead.")
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 })
  }

  const filteredLandmarks = CAMPUS_LANDMARKS.filter((l) =>
    search.trim().toLowerCase().split(/\s+/).every(word => l.name.toLowerCase().includes(word))
  )

  const handleConfirm = () => {
    if (selected) {
      onSelect(selected)
      onClose()
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl max-h-[90dvh] flex flex-col p-0 overflow-hidden sm:rounded-2xl">
        <DialogHeader className="p-4 sm:p-6 pb-2 border-b border-border/80">
          <DialogTitle className="text-lg font-bold flex items-center gap-2">
            <MapPin className="size-5 text-primary" />
            <span>{title}</span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            Choose Peenya RTC, a saved landmark, or a map pin. Your current location is optional.
          </DialogDescription>
        </DialogHeader>

        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto min-h-0">
          {/* Search Landmarks */}
          <div className="relative">
            <Search className="size-4 text-muted-foreground absolute left-3 top-2.5 pointer-events-none" />
            <Input
              placeholder="Search campus buildings, gates, transit..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-9 text-xs"
            />
          </div>

          <Button type="button" variant="outline" size="sm" className="w-full gap-2" onClick={useCurrentLocation} disabled={locating}>
            <LocateFixed className="size-4" /> {locating ? "Finding your location…" : "Use current location"}
          </Button>
          {locationError && <p role="status" className="text-xs text-muted-foreground">{locationError}</p>}

          {/* Quick Landmark Badges */}
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pb-1">
            {filteredLandmarks.map((loc) => {
              const isSelected = selected?.name === loc.name
              return (
                <button
                  key={loc.name}
                  type="button"
                  onClick={() => setSelected(loc)}
                  className={`text-[11px] px-2.5 py-1 rounded-full border transition-all cursor-pointer flex items-center gap-1.5 ${
                    isSelected
                      ? "bg-primary text-primary-foreground border-primary font-semibold shadow-xs"
                      : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground border-border/70"
                  }`}
                >
                  <MapPin className="size-3" />
                  <span>{loc.name}</span>
                </button>
              )
            })}
          </div>

          {filteredLandmarks.length === 0 && <p className="text-xs text-muted-foreground">No saved landmark found. Move the map and drop a pin.</p>}

          {/* Interactive Leaflet Map */}
          <div className="rounded-xl overflow-hidden border border-border">
            <CampusMap
              height="260px"
              selectedLocation={selected}
              onLocationSelect={setSelected}
            />
          </div>

          {/* Selected Location Pill */}
          {selected && (
            <div className="p-2.5 rounded-lg bg-primary/5 border border-primary/20 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 truncate">
                <Compass className="size-4 text-primary shrink-0" />
                <span className="font-semibold text-foreground truncate">{selected.name}</span>
              </div>
              <span className="text-[10px] font-mono text-muted-foreground shrink-0 ml-2">
                {selected.lat.toFixed(4)}, {selected.lng.toFixed(4)}
              </span>
            </div>
          )}
        </div>

        <DialogFooter className="p-4 sm:p-6 pt-2 border-t border-border/80 flex sm:justify-between items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} className="text-xs cursor-pointer">
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={handleConfirm}
            disabled={!selected}
            className="text-xs font-semibold gap-1.5 cursor-pointer shadow-xs"
          >
            <Check className="size-3.5" />
            <span>Select This Location</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
