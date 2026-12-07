import { computePosition, flip, inline, shift } from "@floating-ui/dom"
import { normalizeRelativeURLs } from "../../util/path"

const p = new DOMParser()

// ── Timeline popovers ──
// Timeline popovers are appended to <body> (to escape sidebar stacking
// contexts), so they can't rely on the CSS `a:hover .popover` rule and are
// shown/hidden from JS instead. Visibility is driven by whether the pointer is
// currently over the link or the popover, checked every time, so a popover
// can never outlive the hover, even if the fetch resolves after the pointer
// has already left, or the timeline scrolls out from under a still pointer.
const timelinePopovers = new Map<string, HTMLElement>()
const timelineFetches = new Map<string, Promise<HTMLElement | null>>()
let hoveredTimelineLink: HTMLLinkElement | null = null
let hoveredTimelinePopover: HTMLElement | null = null
let timelineHideTimeout: ReturnType<typeof setTimeout> | undefined

function hideTimelinePopovers(except?: HTMLElement) {
  for (const el of timelinePopovers.values()) {
    if (el === except) continue
    el.style.visibility = "hidden"
    el.style.opacity = "0"
  }
}

function scheduleTimelineHide() {
  clearTimeout(timelineHideTimeout)
  timelineHideTimeout = setTimeout(() => {
    if (!hoveredTimelineLink && !hoveredTimelinePopover) hideTimelinePopovers()
  }, 100)
}

function timelineLinkLeave() {
  hoveredTimelineLink = null
  scheduleTimelineHide()
}

async function fetchPopover(targetUrl: URL): Promise<HTMLElement | null> {
  const contents = await fetch(`${targetUrl}`)
    .then((res) => res.text())
    .catch((err) => {
      console.error(err)
    })
  if (!contents) return null
  const html = p.parseFromString(contents, "text/html")
  normalizeRelativeURLs(html, targetUrl)
  const elts = [...html.getElementsByClassName("popover-hint")]
  if (elts.length === 0) return null

  const popoverElement = document.createElement("div")
  popoverElement.classList.add("popover")
  const popoverInner = document.createElement("div")
  popoverInner.classList.add("popover-inner")
  popoverElement.appendChild(popoverInner)
  elts.forEach((elt) => popoverInner.appendChild(elt))
  return popoverElement
}

function scrollToHash(popoverElement: HTMLElement, hash: string) {
  if (hash === "") return
  const popoverInner = popoverElement.querySelector(".popover-inner") as HTMLElement | null
  const heading = popoverInner?.querySelector(hash) as HTMLElement | null
  if (popoverInner && heading) {
    // leave ~12px of buffer when scrolling to a heading
    popoverInner.scroll({ top: heading.offsetTop - 12, behavior: "instant" })
  }
}

async function mouseEnterHandler(
  this: HTMLLinkElement,
  { clientX, clientY }: { clientX: number; clientY: number },
) {
  const link = this
  const isTimeline = link.closest(".timeline") !== null

  async function setPosition(popoverElement: HTMLElement) {
    const { x, y } = await computePosition(link, popoverElement, {
      strategy: isTimeline ? "fixed" : "absolute",
      middleware: [inline({ x: clientX, y: clientY }), shift(), flip()],
    })
    Object.assign(popoverElement.style, {
      left: `${x}px`,
      top: `${y}px`,
    })
  }

  const thisUrl = new URL(document.location.href)
  thisUrl.hash = ""
  thisUrl.search = ""
  const targetUrl = new URL(link.href)
  const hash = targetUrl.hash
  targetUrl.hash = ""
  targetUrl.search = ""

  if (isTimeline) {
    hoveredTimelineLink = link
    clearTimeout(timelineHideTimeout)
    // only one timeline popover at a time
    const key = link.dataset.slug ?? targetUrl.toString()
    hideTimelinePopovers(timelinePopovers.get(key))

    // prevent hover of the same page
    if (thisUrl.toString() === targetUrl.toString()) return

    let popoverElement = timelinePopovers.get(key) ?? null
    if (!popoverElement) {
      // dedupe concurrent fetches for the same entry
      let pending = timelineFetches.get(key)
      if (!pending) {
        pending = fetchPopover(targetUrl)
        timelineFetches.set(key, pending)
      }
      popoverElement = await pending
      timelineFetches.delete(key)
      if (!popoverElement) return

      if (!timelinePopovers.has(key)) {
        // Append to body so the popover escapes sidebar stacking contexts
        popoverElement.style.position = "fixed"
        popoverElement.style.zIndex = "9999"
        popoverElement.dataset.popoverFor = key
        popoverElement.addEventListener("mouseenter", () => {
          hoveredTimelinePopover = popoverElement
          clearTimeout(timelineHideTimeout)
        })
        popoverElement.addEventListener("mouseleave", () => {
          hoveredTimelinePopover = null
          scheduleTimelineHide()
        })
        document.body.appendChild(popoverElement)
        timelinePopovers.set(key, popoverElement)
      }
      popoverElement = timelinePopovers.get(key)!
    }

    // the pointer may have left (or moved to another node) while fetching
    if (hoveredTimelineLink !== link) return

    await setPosition(popoverElement)
    if (hoveredTimelineLink !== link) return
    hideTimelinePopovers(popoverElement)
    popoverElement.style.visibility = "visible"
    popoverElement.style.opacity = "1"
    scrollToHash(popoverElement, hash)
    return
  }

  const hasAlreadyBeenFetched = () =>
    [...link.children].some((child) => child.classList.contains("popover"))

  // dont refetch if there's already a popover
  if (hasAlreadyBeenFetched()) {
    return setPosition(link.lastChild as HTMLElement)
  }

  // prevent hover of the same page
  if (thisUrl.toString() === targetUrl.toString()) return

  const popoverElement = await fetchPopover(targetUrl)

  // bailout if another popover exists
  if (!popoverElement || hasAlreadyBeenFetched()) return

  setPosition(popoverElement)
  link.appendChild(popoverElement)
  scrollToHash(popoverElement, hash)
}

document.addEventListener("nav", () => {
  // Clean up body-appended timeline popovers on navigation
  document.querySelectorAll(".popover[data-popover-for]").forEach((el) => el.remove())
  timelinePopovers.clear()
  timelineFetches.clear()
  hoveredTimelineLink = null
  hoveredTimelinePopover = null
  clearTimeout(timelineHideTimeout)

  const links = [...document.getElementsByClassName("internal")] as HTMLLinkElement[]
  for (const link of links) {
    link.removeEventListener("mouseenter", mouseEnterHandler)
    link.addEventListener("mouseenter", mouseEnterHandler)
    if (link.closest(".timeline")) {
      link.removeEventListener("mouseleave", timelineLinkLeave)
      link.addEventListener("mouseleave", timelineLinkLeave)
    }
  }

  // Hide timeline popovers as soon as the timeline is dragged, wheeled or
  // swiped, since the hovered node moves out from under the pointer.
  const timeline = document.getElementById("timeline-container")
  if (timeline) {
    const hideNow = () => {
      hoveredTimelineLink = null
      hideTimelinePopovers()
    }
    timeline.addEventListener("wheel", hideNow, { passive: true })
    timeline.addEventListener("mousedown", hideNow)
    timeline.addEventListener("touchstart", hideNow, { passive: true })
  }
})
