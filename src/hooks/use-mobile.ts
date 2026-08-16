import * as React from "react"

// Alizarin desktop contract: every supported Tauri width (>= 720px) uses the
// desktop Sidebar model, so the shadcn mobile/Sheet branch only activates
// below 720px. Exactly 720px stays desktop (normal `< breakpoint` semantics,
// docs/R6B_SHADCN_SIDEBAR.md §4.3).
const MOBILE_BREAKPOINT = 720

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}
