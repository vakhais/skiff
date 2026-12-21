//! Capture only the native page surface, never the user's desktop.
use super::{oneshot, Result, WebView};
type Reply = oneshot::Sender<Result<Vec<u8>>>;
const ERROR: &str = "웹 화면을 캡처하지 못했습니다.";

#[cfg(windows)]
pub(super) fn start(view: &WebView, reply: Reply) -> Result<()> {
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows::Win32::{
        Foundation::HGLOBAL,
        System::Com::{
            IStream, StructuredStorage::CreateStreamOnHGlobal, STATFLAG_NONAME, STATSTG,
            STREAM_SEEK_SET,
        },
    };
    use wry::WebViewExtWindows;

    fn read(stream: &IStream) -> Result<Vec<u8>> {
        // The stream owns its HGLOBAL. Use the written length, not the
        // allocation capacity, and keep the COM objects on the UI thread.
        unsafe {
            let mut info = STATSTG::default();
            stream.Stat(&mut info, STATFLAG_NONAME).map_err(|_| ERROR)?;
            if info.cbSize == 0 || info.cbSize > 24 * 1024 * 1024 {
                return Err(ERROR.into());
            }
            stream.Seek(0, STREAM_SEEK_SET, None).map_err(|_| ERROR)?;
            let mut buffer = vec![0u8; info.cbSize as usize];
            let mut count = 0;
            stream
                .Read(
                    buffer.as_mut_ptr().cast(),
                    buffer.len() as u32,
                    Some(&mut count),
                )
                .ok()
                .map_err(|_| ERROR)?;
            if count as usize != buffer.len() {
                return Err(ERROR.into());
            }
            Ok(buffer)
        }
    }
    let stream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true) }.map_err(|_| ERROR)?;
    let output = stream.clone();
    let handler = CapturePreviewCompletedHandler::create(Box::new(move |res| {
        let result = res
            .map_err(|_| ERROR.to_string())
            .and_then(|_| read(&output));
        let _ = reply.send(result);
        Ok(())
    }));
    unsafe {
        view.webview().CapturePreview(
            COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
            &stream,
            &handler,
        )
    }
    .map_err(|_| ERROR.into())
}

#[cfg(target_os = "macos")]
pub(super) fn start(view: &WebView, reply: Reply) -> Result<()> {
    use block2::RcBlock;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError};
    use wry::WebViewExtMacOS;

    let reply = std::cell::RefCell::new(Some(reply));
    let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        let Some(reply) = reply.borrow_mut().take() else {
            return;
        };
        // AppKit owns the snapshot until this callback returns.
        let bytes = unsafe {
            image
                .as_ref()
                .filter(|_| error.is_null())
                .and_then(|i| i.TIFFRepresentation())
                .and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff))
                .and_then(|bitmap| {
                    bitmap.representationUsingType_properties(
                        NSBitmapImageFileType::PNG,
                        &NSDictionary::new(),
                    )
                })
                .map(|data| data.to_vec())
        };
        let _ = reply.send(bytes.ok_or_else(|| ERROR.to_string()));
    });
    unsafe {
        view.webview()
            .takeSnapshotWithConfiguration_completionHandler(None, &block)
    };
    Ok(())
}

#[cfg(not(any(target_os = "macos", windows)))]
pub(super) fn start(_: &WebView, _: Reply) -> Result<()> {
    Err("이 플랫폼에서는 화면 캡처를 지원하지 않습니다.".into())
}
