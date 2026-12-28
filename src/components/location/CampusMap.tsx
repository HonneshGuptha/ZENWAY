import * as React from "react"
import L from "leaflet"
import { Compass, Navigation } from "lucide-react"
import { Button } from "@/components/ui/button"
import { calculateRoute, type RouteResult } from "@/lib/routing"
import { RTC_CAMPUS_LOCATION, type CampusLocation } from "@/constants/campus"

export type { CampusLocation }

interface CampusMapProps {
  initialLat?: number
  initialLng?: number
  zoom?: number
  interactive?: boolean
  selectedLocation?: CampusLocation | null
  destinationLocation?: CampusLocation | null
  onLocationSelect?: (loc: CampusLocation) => void
  showRoute?: boolean
  height?: string
  className?: string
}

export function CampusMap({
  initialLat = RTC_CAMPUS_LOCATION.lat,
  initialLng = RTC_CAMPUS_LOCATION.lng,
  zoom = 15,
  interactive = true,
  selectedLocation,
  destinationLocation,
  onLocationSelect,
  showRoute = false,
  height = "320px",
  className = "",
}: CampusMapProps) {
  const mapContainerRef = React.useRef<HTMLDivElement>(null)
  const mapInstanceRef = React.useRef<L.Map | null>(null)
  const markersLayerRef = React.useRef<L.LayerGroup | null>(null)
  const routePolylineRef = React.useRef<L.Polyline | null>(null)
  const [routeInfo, setRouteInfo] = React.useState<RouteResult | null>(null)

  // Initialize Map
  React.useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return

    const map = L.map(mapContainerRef.current, {
      center: [initialLat, initialLng],
      zoom: zoom,
      zoomControl: interactive,
      dragging: interactive,
      scrollWheelZoom: interactive ? "center" : false,
      attributionControl: false,
    })

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
    }).addTo(map)

    const markersLayer = L.layerGroup().addTo(map)
    markersLayerRef.current = markersLayer
    mapInstanceRef.current = map

    return () => {
      map.remove()
      mapInstanceRef.current = null
      markersLayerRef.current = null
      routePolylineRef.current = null
    }
  }, [initialLat, initialLng, zoom, interactive])

  React.useEffect(() => {
    const map = mapInstanceRef.current
    if (!map || !interactive || !onLocationSelect) return
    const onClick = (e: L.LeafletMouseEvent) => {
      onLocationSelect({
        name: `Pin: ${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)}`,
        lat: e.latlng.lat,
        lng: e.latlng.lng,
        category: "general",
      })
    }
    map.on("click", onClick)
    return () => { map.off("click", onClick) }
  }, [initialLat, initialLng, zoom, interactive, onLocationSelect])

  // Update Markers & Route
  React.useEffect(() => {
    let cancelled = false
    const map = mapInstanceRef.current
    const markersLayer = markersLayerRef.current
    if (!map || !markersLayer) return

    markersLayer.clearLayers()
    if (routePolylineRef.current) {
      routePolylineRef.current.remove()
      routePolylineRef.current = null
    }

    // Default icon creator
    const createCustomIcon = (color: string, label: string) =>
      L.divIcon({
        className: "custom-map-pin",
        html: `
          <div style="background-color: ${color}; width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 6px rgba(0,0,0,0.3); border: 2px solid white; color: white; font-size: 11px; font-weight: bold;">
            ${label}
          </div>
        `,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      })

    const popup = (name: string, description: string) => {
      const container = document.createElement("div")
      const title = document.createElement("strong")
      title.textContent = name
      const detail = document.createElement("div")
      detail.textContent = description
      container.append(title, detail)
      return container
    }

    // Selected (Origin / Pickup) Marker
    if (selectedLocation) {
      const marker = L.marker([selectedLocation.lat, selectedLocation.lng], {
        icon: createCustomIcon("#2563eb", "A"),
      }).addTo(markersLayer)
      marker.bindPopup(popup(selectedLocation.name, "Pickup / Origin"))
    }

    // Destination Marker
    if (destinationLocation) {
      const destMarker = L.marker([destinationLocation.lat, destinationLocation.lng], {
        icon: createCustomIcon("#16a34a", "B"),
      }).addTo(markersLayer)
      destMarker.bindPopup(popup(destinationLocation.name, "Drop-off / Destination"))
    }

    // Draw Route Polyline with Real Routing Engine
    if (showRoute && selectedLocation && destinationLocation) {
      calculateRoute(
        selectedLocation.lat,
        selectedLocation.lng,
        destinationLocation.lat,
        destinationLocation.lng
      ).then((res) => {
        if (cancelled || mapInstanceRef.current !== map) return
        setRouteInfo(res)

        if (routePolylineRef.current) {
          routePolylineRef.current.remove()
        }

        const polyline = L.polyline(res.coordinates, {
          color: "#2563eb",
          weight: 4,
          opacity: 0.85,
        }).addTo(map)

        routePolylineRef.current = polyline
        map.fitBounds(polyline.getBounds(), { padding: [35, 35] })
      })
    } else if (selectedLocation) {
      map.setView([selectedLocation.lat, selectedLocation.lng], 15)
    }

    return () => {
      cancelled = true
    }
  }, [initialLat, initialLng, zoom, interactive, selectedLocation, destinationLocation, showRoute])

  const effectiveRouteInfo = (showRoute && selectedLocation && destinationLocation) ? routeInfo : null

  const handleCenterCampus = () => {
    if (mapInstanceRef.current) {
      mapInstanceRef.current.setView([RTC_CAMPUS_LOCATION.lat, RTC_CAMPUS_LOCATION.lng], 15)
    }
  }

  return (
    <div className={`relative overflow-hidden rounded-xl border border-border shadow-xs ${className}`}>
      <div ref={mapContainerRef} style={{ height, width: "100%" }} className="z-10" />

      {/* Floating Route Summary Badge */}
      {effectiveRouteInfo && (
        <div className="absolute top-3 left-3 z-20 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-background/95 backdrop-blur-md border border-border shadow-md text-xs font-semibold text-foreground">
          <Navigation className="size-3.5 text-primary" />
          <span>{effectiveRouteInfo.summary}</span>
        </div>
      )}

      {/* Floating Campus Center Button */}
      {interactive && (
        <div className="absolute top-3 right-3 z-20 flex flex-col gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            onClick={handleCenterCampus}
            className="h-8 px-2.5 bg-background/90 backdrop-blur-sm shadow-sm text-xs font-medium cursor-pointer gap-1.5"
            title="Center on Campus"
          >
            <Compass className="size-3.5 text-primary" />
            <span className="hidden sm:inline">Peenya RTC</span>
          </Button>
        </div>
      )}

      {/* Map Attribution Banner */}
      <div className="absolute bottom-1 right-2 z-20 text-[9px] text-muted-foreground/80 bg-background/70 px-1.5 py-0.5 rounded pointer-events-none">
        © OpenStreetMap contributors
      </div>
    </div>
  )
}
