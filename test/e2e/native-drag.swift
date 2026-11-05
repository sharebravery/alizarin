import Foundation
import CoreGraphics
import AppKit
import ApplicationServices

// 1. Verify macOS Accessibility / PostEvent permission
let hasPostEventAccess: Bool
if #available(macOS 10.15, *) {
    hasPostEventAccess = CGPreflightPostEventAccess()
} else {
    hasPostEventAccess = AXIsProcessTrusted()
}

if !hasPostEventAccess {
    fputs("ERROR: macOS Accessibility/PostEvent permission is not granted for this process.\n", stderr)
    fputs("Grant Accessibility permission to the terminal/test runner in:\n", stderr)
    fputs("  System Settings > Privacy & Security > Accessibility\n", stderr)
    exit(2)
}

guard CommandLine.arguments.count >= 5 else {
    fputs("Usage: native-drag <relStartX> <relStartY> <relEndX> <relEndY> [steps] [stepDelayMs]\n", stderr)
    exit(1)
}

guard let relStartX = Double(CommandLine.arguments[1]),
      let relStartY = Double(CommandLine.arguments[2]),
      let relEndX = Double(CommandLine.arguments[3]),
      let relEndY = Double(CommandLine.arguments[4]) else {
    fputs("Invalid coordinates\n", stderr)
    exit(1)
}

let steps = CommandLine.arguments.count >= 6 ? (Int(CommandLine.arguments[5]) ?? 20) : 20
let stepDelayMs = CommandLine.arguments.count >= 7 ? (UInt32(CommandLine.arguments[6]) ?? 15) : 15

// 2. Bring Alizarin to foreground
let apps = NSWorkspace.shared.runningApplications.filter {
    $0.localizedName?.lowercased().contains("alizarin") == true ||
    $0.bundleIdentifier?.lowercased().contains("alizarin") == true
}
if apps.isEmpty {
    fputs("ERROR: No running Alizarin application process found.\n", stderr)
    exit(3)
}
let appPids = Set(apps.map { $0.processIdentifier })
for app in apps {
    app.activate()
}
usleep(80_000)

// 3. Query exact window bounds from Quartz WindowServer
var windowOrigin: CGPoint?
if let windowList = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
    for w in windowList {
        let owner = w[kCGWindowOwnerName as String] as? String ?? ""
        let ownerPID = w[kCGWindowOwnerPID as String] as? pid_t ?? 0
        if appPids.contains(ownerPID) || owner.lowercased().contains("alizarin") {
            if let boundsDict = w[kCGWindowBounds as String] as? [String: Any],
               let x = boundsDict["X"] as? Double,
               let y = boundsDict["Y"] as? Double,
               let width = boundsDict["Width"] as? Double,
               let height = boundsDict["Height"] as? Double,
               width > 200 && height > 200 {
                windowOrigin = CGPoint(x: x, y: y)
                break
            }
        }
    }
}

guard let origin = windowOrigin else {
    fputs("ERROR: Could not find running Alizarin window bounds in Quartz WindowServer.\n", stderr)
    exit(4)
}

let startX = origin.x + relStartX
let startY = origin.y + relStartY
let endX = origin.x + relEndX
let endY = origin.y + relEndY

let source = CGEventSource(stateID: .hidSystemState)

// Exactly ONE event tap path: .cghidEventTap
func postEvent(_ evt: CGEvent?) {
    guard let evt = evt else { return }
    evt.post(tap: .cghidEventTap)
}

// 1. Move to start
let startPoint = CGPoint(x: startX, y: startY)
CGWarpMouseCursorPosition(startPoint)
if let moveEvt = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: startPoint, mouseButton: .left) {
    postEvent(moveEvt)
}
usleep(50_000)

// 2. Mouse Down
if let downEvt = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: startPoint, mouseButton: .left) {
    downEvt.setIntegerValueField(.mouseEventButtonNumber, value: 0)
    downEvt.setIntegerValueField(.mouseEventClickState, value: 1)
    postEvent(downEvt)
}
usleep(50_000)

// 3. Drag in interpolated steps
for i in 1...steps {
    let t = Double(i) / Double(steps)
    let currentX = startX + (endX - startX) * t
    let currentY = startY + (endY - startY) * t
    let point = CGPoint(x: currentX, y: currentY)
    CGWarpMouseCursorPosition(point)
    if let dragEvt = CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left) {
        dragEvt.setIntegerValueField(.mouseEventButtonNumber, value: 0)
        dragEvt.setIntegerValueField(.mouseEventClickState, value: 1)
        postEvent(dragEvt)
    }
    usleep(stepDelayMs * 1000)
}

usleep(50_000)

// 4. Mouse Up
let endPoint = CGPoint(x: endX, y: endY)
CGWarpMouseCursorPosition(endPoint)
if let upEvt = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: endPoint, mouseButton: .left) {
    upEvt.setIntegerValueField(.mouseEventButtonNumber, value: 0)
    upEvt.setIntegerValueField(.mouseEventClickState, value: 1)
    postEvent(upEvt)
}
usleep(100_000)
