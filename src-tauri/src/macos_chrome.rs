use dispatch2::DispatchQueue;
use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::NSPoint;
use tauri::{Runtime, WebviewWindow};

// Half of the shared `--titlebar-height` in src/styles/theme.css.
const TITLEBAR_CENTER_Y: f64 = 21.0;

/// Keep the native controls on the same axis as the editor's WebView title bar.
pub(crate) fn align_traffic_lights<R: Runtime>(window: &WebviewWindow<R>) {
    let target = window.clone();
    // Native resize events can arrive before AppKit has laid out the title bar.
    DispatchQueue::main().exec_async(move || {
        let Ok(handle) = target.ns_window() else {
            return;
        };
        // Tauri returns the AppKit handle for this exact window. Borrow it only
        // during this main-thread callback.
        let Some(window) = (unsafe { handle.cast::<NSWindow>().as_ref() }) else {
            return;
        };
        if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
            return;
        }
        let height = window.frame().size.height;
        if height < TITLEBAR_CENTER_Y {
            return;
        }
        // The WebView covers the entire overlay window, including its title bar.
        let center = NSPoint::new(0.0, height - TITLEBAR_CENTER_Y);

        for kind in [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ] {
            let Some(button) = window.standardWindowButton(kind) else {
                continue;
            };
            // The parent owns this live button until the main-thread callback returns.
            let Some(parent) = (unsafe { button.superview() }) else {
                continue;
            };
            if button.isHiddenOrHasHiddenAncestor() {
                continue;
            }
            let frame = button.frame();
            let origin_y = parent.convertPoint_fromView(center, None).y - frame.size.height / 2.0;
            if (origin_y - frame.origin.y).abs() > 0.25 {
                button.setFrameOrigin(NSPoint::new(frame.origin.x, origin_y));
            }
        }
    });
}
