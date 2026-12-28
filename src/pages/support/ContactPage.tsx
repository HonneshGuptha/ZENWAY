import * as React from "react"
import { motion } from "motion/react"
import { useRouter } from "@/context/RouterContext"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Mail, Send, ArrowLeft } from "lucide-react"
import { SUPPORT_EMAIL, buildSupportMailto } from "@/lib/supportContact"
import { pageTransitionVariants } from "@/lib/motion"

export function ContactPage() {
  const { navigate } = useRouter()
  const [subject, setSubject] = React.useState("")
  const [message, setMessage] = React.useState("")
  const [draftOpened, setDraftOpened] = React.useState(false)
  const mailto = buildSupportMailto(subject, message)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!mailto) return
    window.location.href = mailto
    setDraftOpened(true)

  }

  return (
    <motion.div
      variants={pageTransitionVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className="max-w-4xl mx-auto space-y-6 pt-4 pb-12"
    >
      <div className="flex items-center justify-between pb-3 border-b border-border/80">
        <div className="flex items-center gap-2">
          <Mail className="size-6 text-primary" />
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
            Contact ZENWAY Support
          </h1>
        </div>
        <Button variant="ghost" size="sm" onClick={() => navigate("/")} className="gap-1.5 text-xs cursor-pointer">
          <ArrowLeft className="size-3.5" />
          <span>Back to Campus</span>
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="space-y-4">
          <Card className="border-border/80 p-5 space-y-3">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-600">
                <Mail className="size-4" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-mono text-muted-foreground block">Email Desk</span>
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className="text-xs font-bold text-foreground hover:underline block break-all"
                >
                  {SUPPORT_EMAIL}
                </a>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              For verification, account privacy, booking and safety questions. Do not include passwords or identity document images.
            </p>
          </Card>
        </div>

        <div className="md:col-span-2">
          <Card className="border-border/80 shadow-xs">
            <CardHeader className="pb-4">
              <CardTitle className="text-base font-bold">Prepare an Email Inquiry</CardTitle>
              <CardDescription className="text-xs">
                Compose a message here, then review and send it from your own email app. ZENWAY does not send it automatically.
              </CardDescription>
            </CardHeader>
            <form onSubmit={handleSubmit}>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="contact-sub" className="text-xs font-medium">Subject *</Label>
                  <Input
                    id="contact-sub"
                    placeholder="e.g. Question about vehicle verification status"
                    value={subject}
                    maxLength={120}
                    onChange={(e) => { setSubject(e.target.value); setDraftOpened(false) }}
                    required
                    className="text-xs h-9"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="contact-msg" className="text-xs font-medium">Message *</Label>
                  <Textarea
                    id="contact-msg"
                    placeholder="Include a booking or listing reference if relevant. Avoid sensitive personal information."
                    value={message}
                    maxLength={1500}
                    onChange={(e) => { setMessage(e.target.value); setDraftOpened(false) }}
                    required
                    className="text-xs min-h-[120px]"
                  />
                </div>

                <Button
                  type="submit"
                  disabled={!mailto}
                  className="w-full sm:w-auto text-xs font-semibold gap-1.5 cursor-pointer shadow-xs"
                >
                  <Send className="size-3.5" />
                  <span>Open email draft</span>
                </Button>
                {draftOpened && <p role="status" className="text-xs text-muted-foreground">Your email app may open. Nothing has been sent by ZENWAY. If no app opens, copy the text and send it to the email address shown.</p>}
              </CardContent>
            </form>
          </Card>
        </div>
      </div>
    </motion.div>
  )
}
