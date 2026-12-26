// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { RentalLicenceHandoff } from "@/components/exchange/RentalLicenceHandoff"

describe("Rental licence handoff guidance reuses the booking categories", () => {
  it("does not ask an exempt bicycle or verified low-speed scooter renter for a licence", () => {
    expect(renderToStaticMarkup(<RentalLicenceHandoff role="renter" vehicle={{type:"bicycle"}}/>)).toBe("")
    expect(renderToStaticMarkup(<RentalLicenceHandoff role="owner" vehicle={{type:"e_scooter",ev_speed_class:"low_speed_exempt",ev_exemption_verified:true}}/>)).toBe("")
  })
  it("shows the correct required category and role-specific instructions", () => {
    const owner = renderToStaticMarkup(<RentalLicenceHandoff role="owner" vehicle={{type:"car"}}/>)
    expect(owner).toContain("LMV")
    expect(owner).toContain("Before handing over the keys")
    const renter = renderToStaticMarkup(<RentalLicenceHandoff role="renter" vehicle={{type:"motorcycle",transmission_type:"gearless"}}/>)
    expect(renter).toContain("MCWOG or MCWG")
    expect(renter).toContain("Bring your valid driving licence")
    expect(renderToStaticMarkup(<RentalLicenceHandoff role="renter" vehicle={{type:"motorcycle",transmission_type:"geared"}}/>)).toContain("MCWG")
  })
  it("warns on an unresolved legacy classification without suggesting eligibility", () => {
    expect(renderToStaticMarkup(<RentalLicenceHandoff role="owner" vehicle={{type:"e_scooter",ev_speed_class:"high_speed_registered"}}/>)).toContain("classification needs review")
    expect(renderToStaticMarkup(<RentalLicenceHandoff role="renter" vehicle={null}/>)).toBe("")
  })
})
