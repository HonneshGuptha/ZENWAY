import * as React from "react"
import L from "leaflet"
import type { VisibleRentalLocation } from "@/services/rentalLocationService"

/** Map instance remains stable; latest position replaces the marker, never draws a trail. */
export function RentalLiveMap({ fix, label = "Latest shared rental position map" }: { fix: VisibleRentalLocation; label?: string }) {
  const element = React.useRef<HTMLDivElement>(null)
  const map = React.useRef<L.Map | null>(null)
  const marker = React.useRef<L.CircleMarker | null>(null)
  const accuracy = React.useRef<L.Circle | null>(null)
  const initialPosition = React.useRef<L.LatLngTuple>([fix.latitude, fix.longitude])

  React.useEffect(() => {
    if (!element.current) return
    const instance = L.map(element.current, { scrollWheelZoom: false })
    instance.setView(initialPosition.current, 16)
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      referrerPolicy: "strict-origin-when-cross-origin",
    }).addTo(instance)
    map.current = instance
    return () => {
      instance.remove()
      map.current = null
      marker.current = null
      accuracy.current = null
    }
  }, [])

  React.useEffect(() => {
    if (!map.current) return
    const point: L.LatLngTuple = [fix.latitude, fix.longitude]
    if (!marker.current) {
      map.current.setView(point, 16)
      marker.current = L.circleMarker(point, { radius: 8, color: "#fff", weight: 2, fillColor: "#2563eb", fillOpacity: 1 }).addTo(map.current)
      accuracy.current = L.circle(point, { radius: fix.accuracy, color: "#2563eb", weight: 1, fillOpacity: 0.1 }).addTo(map.current)
    } else {
      marker.current.setLatLng(point)
      accuracy.current?.setLatLng(point).setRadius(fix.accuracy)
      map.current.panTo(point, { animate: false })
    }
  }, [fix.latitude, fix.longitude, fix.accuracy])

  return <div ref={element} role="region" aria-label={label} className="h-52 w-full rounded-lg border border-border overflow-hidden z-0" />
}
