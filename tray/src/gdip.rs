//! GDI+, the drawing engine that comes with Windows (the same one .NET's System.Drawing uses),
//! through its flat C API: anti-aliased shapes, gradients and ClearType text.
#![allow(non_snake_case, dead_code)]

use crate::win::GUID;
use core::ffi::c_void;
use core::ptr::null_mut;

/// An opaque GDI+ object (graphics, pen, brush, path, font, image...).
pub type Gp = *mut c_void;

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct RectF {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl RectF {
    pub fn new(x: f32, y: f32, w: f32, h: f32) -> Self {
        RectF { x, y, w, h }
    }
    pub fn right(&self) -> f32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> f32 {
        self.y + self.h
    }
}

pub const SMOOTHING_ANTIALIAS: i32 = 4;
pub const PIXEL_OFFSET_HIGH_QUALITY: i32 = 2;
pub const PIXEL_OFFSET_HALF: i32 = 4;
pub const TEXT_CLEARTYPE_GRIDFIT: i32 = 5;
pub const INTERPOLATION_NEAREST: i32 = 5;
pub const UNIT_WORLD: i32 = 0;
pub const UNIT_POINT: i32 = 3;
pub const FILL_ALTERNATE: i32 = 0;
pub const MATRIX_PREPEND: i32 = 0;
pub const WRAP_TILE: i32 = 0;
pub const FORMAT_32BPP_ARGB: i32 = 0x0026_200A;
pub const STYLE_REGULAR: i32 = 0;
pub const STYLE_BOLD: i32 = 1;

/// The PNG encoder: {557CF406-1A04-11D3-9A73-0000F81EF32E}
pub const PNG_ENCODER: GUID = GUID { data1: 0x557C_F406, data2: 0x1A04, data3: 0x11D3, data4: [0x9A, 0x73, 0x00, 0x00, 0xF8, 0x1E, 0xF3, 0x2E] };

#[repr(C)]
struct StartupInput {
    version: u32,
    debug_callback: *mut c_void,
    suppress_background_thread: i32,
    suppress_external_codecs: i32,
}

#[repr(C)]
struct StartupOutput {
    hook: Option<unsafe extern "system" fn(*mut usize) -> i32>,
    unhook: Option<unsafe extern "system" fn(usize)>,
}

#[link(name = "gdiplus", kind = "raw-dylib")]
unsafe extern "system" {
    fn GdiplusStartup(token: *mut usize, input: *const StartupInput, output: *mut StartupOutput) -> i32;
    fn GdiplusShutdown(token: usize);
    pub fn GdipCreateFromHDC(hdc: *mut c_void, g: *mut Gp) -> i32;
    pub fn GdipGetImageGraphicsContext(image: Gp, g: *mut Gp) -> i32;
    pub fn GdipDeleteGraphics(g: Gp) -> i32;
    pub fn GdipSetSmoothingMode(g: Gp, mode: i32) -> i32;
    pub fn GdipSetPixelOffsetMode(g: Gp, mode: i32) -> i32;
    pub fn GdipSetTextRenderingHint(g: Gp, hint: i32) -> i32;
    pub fn GdipSetInterpolationMode(g: Gp, mode: i32) -> i32;
    pub fn GdipGraphicsClear(g: Gp, argb: u32) -> i32;
    pub fn GdipCreatePen1(argb: u32, width: f32, unit: i32, pen: *mut Gp) -> i32;
    pub fn GdipDeletePen(pen: Gp) -> i32;
    pub fn GdipCreateSolidFill(argb: u32, brush: *mut Gp) -> i32;
    pub fn GdipCreateLineBrushFromRectWithAngle(rect: *const RectF, c1: u32, c2: u32, angle: f32, scalable: i32, wrap: i32, brush: *mut Gp) -> i32;
    pub fn GdipDeleteBrush(brush: Gp) -> i32;
    pub fn GdipCreatePath(fill_mode: i32, path: *mut Gp) -> i32;
    pub fn GdipDeletePath(path: Gp) -> i32;
    pub fn GdipAddPathArc(path: Gp, x: f32, y: f32, w: f32, h: f32, start: f32, sweep: f32) -> i32;
    pub fn GdipClosePathFigure(path: Gp) -> i32;
    pub fn GdipAddPathPath(path: Gp, add: Gp, connect: i32) -> i32;
    pub fn GdipAddPathString(path: Gp, s: *const u16, len: i32, family: Gp, style: i32, em: f32, layout: *const RectF, format: Gp) -> i32;
    pub fn GdipGetPathWorldBounds(path: Gp, bounds: *mut RectF, matrix: Gp, pen: Gp) -> i32;
    pub fn GdipTransformPath(path: Gp, matrix: Gp) -> i32;
    pub fn GdipCreateMatrix(m: *mut Gp) -> i32;
    pub fn GdipDeleteMatrix(m: Gp) -> i32;
    pub fn GdipTranslateMatrix(m: Gp, dx: f32, dy: f32, order: i32) -> i32;
    pub fn GdipScaleMatrix(m: Gp, sx: f32, sy: f32, order: i32) -> i32;
    pub fn GdipFillPath(g: Gp, brush: Gp, path: Gp) -> i32;
    pub fn GdipDrawPath(g: Gp, pen: Gp, path: Gp) -> i32;
    pub fn GdipFillEllipse(g: Gp, brush: Gp, x: f32, y: f32, w: f32, h: f32) -> i32;
    pub fn GdipFillRectangleI(g: Gp, brush: Gp, x: i32, y: i32, w: i32, h: i32) -> i32;
    pub fn GdipDrawRectangleI(g: Gp, pen: Gp, x: i32, y: i32, w: i32, h: i32) -> i32;
    pub fn GdipDrawLineI(g: Gp, pen: Gp, x1: i32, y1: i32, x2: i32, y2: i32) -> i32;
    pub fn GdipCreateFontFamilyFromName(name: *const u16, collection: Gp, family: *mut Gp) -> i32;
    pub fn GdipDeleteFontFamily(family: Gp) -> i32;
    pub fn GdipCreateFont(family: Gp, size: f32, style: i32, unit: i32, font: *mut Gp) -> i32;
    pub fn GdipDeleteFont(font: Gp) -> i32;
    pub fn GdipDrawString(g: Gp, s: *const u16, len: i32, font: Gp, layout: *const RectF, format: Gp, brush: Gp) -> i32;
    pub fn GdipStringFormatGetGenericTypographic(format: *mut Gp) -> i32;
    pub fn GdipCreateStringFormat(flags: i32, language: u16, format: *mut Gp) -> i32;
    pub fn GdipSetStringFormatLineAlign(format: Gp, align: i32) -> i32;
    pub fn GdipDeleteStringFormat(format: Gp) -> i32;
    pub fn GdipCreateBitmapFromScan0(w: i32, h: i32, stride: i32, format: i32, scan0: *mut u8, bitmap: *mut Gp) -> i32;
    pub fn GdipCreateBitmapFromHBITMAP(hbm: *mut c_void, palette: *mut c_void, bitmap: *mut Gp) -> i32;
    pub fn GdipCreateHICONFromBitmap(bitmap: Gp, icon: *mut *mut c_void) -> i32;
    pub fn GdipDisposeImage(image: Gp) -> i32;
    pub fn GdipDrawImageRectI(g: Gp, image: Gp, x: i32, y: i32, w: i32, h: i32) -> i32;
    pub fn GdipSaveImageToFile(image: Gp, file: *const u16, encoder: *const GUID, params: *const c_void) -> i32;
}

/// Keeps GDI+ running while alive. Uses this thread's message loop for GDI+'s notifications
/// instead of a separate background thread.
pub struct Session {
    token: usize,
    hook_token: usize,
    unhook: Option<unsafe extern "system" fn(usize)>,
}

impl Session {
    pub fn start() -> Session {
        let input = StartupInput { version: 1, debug_callback: null_mut(), suppress_background_thread: 1, suppress_external_codecs: 0 };
        let mut out = StartupOutput { hook: None, unhook: None };
        let mut token = 0;
        let mut hook_token = 0;
        unsafe {
            GdiplusStartup(&mut token, &input, &mut out);
            if let Some(hook) = out.hook {
                hook(&mut hook_token);
            }
        }
        Session { token, hook_token, unhook: out.unhook }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        unsafe {
            if let Some(unhook) = self.unhook {
                unhook(self.hook_token);
            }
            GdiplusShutdown(self.token);
        }
    }
}

// Small owners that free GDI+ objects when they go out of scope.
macro_rules! owner {
    ($name:ident, $free:ident) => {
        pub struct $name(pub Gp);
        impl Drop for $name {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe { $free(self.0) };
                }
            }
        }
    };
}
owner!(Graphics, GdipDeleteGraphics);
owner!(Pen, GdipDeletePen);
owner!(Brush, GdipDeleteBrush);
owner!(Path, GdipDeletePath);
owner!(Matrix, GdipDeleteMatrix);
owner!(Family, GdipDeleteFontFamily);
owner!(Font, GdipDeleteFont);
owner!(Image, GdipDisposeImage);
owner!(Format, GdipDeleteStringFormat);

pub fn pen(argb: u32, width: f32) -> Pen {
    let mut p = null_mut();
    unsafe { GdipCreatePen1(argb, width, UNIT_WORLD, &mut p) };
    Pen(p)
}

pub fn solid(argb: u32) -> Brush {
    let mut b = null_mut();
    unsafe { GdipCreateSolidFill(argb, &mut b) };
    Brush(b)
}

/// A font family by name, or None if it isn't installed.
pub fn family(name: &str) -> Option<Family> {
    let w = hdr_core::win::wide(name);
    let mut f = null_mut();
    let ok = unsafe { GdipCreateFontFamilyFromName(w.as_ptr(), null_mut(), &mut f) } == 0;
    (ok && !f.is_null()).then_some(Family(f))
}

/// A font by family name and size in points, falling back to Segoe UI.
pub fn font(name: &str, points: f32) -> Font {
    let fam = family(name).or_else(|| family("Segoe UI"));
    let mut f = null_mut();
    if let Some(fam) = &fam {
        unsafe { GdipCreateFont(fam.0, points, STYLE_REGULAR, UNIT_POINT, &mut f) };
    }
    Font(f)
}

/// Draws text at a point, or wrapped inside a box when `w` and `h` aren't zero.
pub fn text(g: Gp, s: &str, font: &Font, brush: &Brush, layout: RectF) {
    let w = hdr_core::win::wide(s);
    unsafe { GdipDrawString(g, w.as_ptr(), -1, font.0, &layout, null_mut(), brush.0) };
}

/// Draws text wrapped inside a box and centered from top to bottom, so one line or two both sit
/// in the middle.
pub fn text_middle(g: Gp, s: &str, font: &Font, brush: &Brush, layout: RectF) {
    const ALIGN_CENTER: i32 = 1;
    let mut f = null_mut();
    unsafe { GdipCreateStringFormat(0, 0, &mut f) };
    let format = Format(f);
    unsafe { GdipSetStringFormatLineAlign(format.0, ALIGN_CENTER) };
    let w = hdr_core::win::wide(s);
    unsafe { GdipDrawString(g, w.as_ptr(), -1, font.0, &layout, format.0, brush.0) };
}
