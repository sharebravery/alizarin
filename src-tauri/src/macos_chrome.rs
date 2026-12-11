use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::NSPoint;
use tauri::{Runtime, WebviewWindow};

// Half of the shared `--titlebar-height` in src/styles/theme.css.
const TITLEBAR_CENTER_Y: f64 = 21.0;

/// Keep the native controls on the same axis as the editor's WebView title bar.
pub(crate) fn align_traffic_lights<R: Runtime>(window: &WebviewWindow<R>) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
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
        let Some(content) = window.contentView() else {
            return;
        };

        let bounds = content.bounds();
        if bounds.size.height < TITLEBAR_CENTER_Y {
            return;
        }
        let y = if content.isFlipped() {
            TITLEBAR_CENTER_Y
        } else {
            bounds.size.height - TITLEBAR_CENTER_Y
        };
        let center = NSPoint::new(bounds.origin.x, bounds.origin.y + y);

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
            let origin_y =
                content.convertPoint_toView(center, Some(&parent)).y - frame.size.height / 2.0;
            if (origin_y - frame.origin.y).abs() > 0.25 {
                button.setFrameOrigin(NSPoint::new(frame.origin.x, origin_y));
            }
        }
    });
}
